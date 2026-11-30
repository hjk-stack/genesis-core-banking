import contextlib
import copy
import importlib.util
import io
import itertools
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('move_uat_network', Path(__file__).with_name('move-uat-network.py'))
move = importlib.util.module_from_spec(spec)
spec.loader.exec_module(move)

# Requested by the bank owner: "Yes prepare port 8443 for azure", then "Yes fix the script, ChatGPT does the DNS". The test
# server as the plan found it on Azure - made up here, with example secret values that must never be printed - and the
# move run against it.
SUB = '00000000-0000-4000-8000-000000000000'
GROUP = '/subscriptions/' + SUB + '/resourceGroups/' + move.RG
ENVS = GROUP + '/providers/Microsoft.App/managedEnvironments/'
REGISTRY = GROUP + '/providers/Microsoft.ContainerRegistry/registries/genesisbankingacr'
ACR = 'genesisbankingacr-example.azurecr.io'
PULL = GROUP + '/providers/Microsoft.ManagedIdentity/userAssignedIdentities/genesis-banking-uat-pull'
ACR_PULL = '7f951dda-4ed3-4680-a7ca-43fe172d538d'
DATABASE = 'genesis-fineract-uat-example.postgres.database.azure.com'
SECRET_VALUES = ('example-db-password-value', 'example-stripe-key-value', 'example-offline-key-value', 'example-registry-password-value',
                 'example-url-password-value')
LOGIN = {'server': ACR, 'username': 'genesisbankingacr', 'passwordSecretRef': 'registry-password'}


def environment(name, network=False):
    return {'id': ENVS + name, 'name': name, 'location': 'Italy North',
            'properties': {'provisioningState': 'Succeeded', 'defaultDomain': name + '-example.italynorth.azurecontainerapps.io',
                           'staticIp': '203.0.113.10' if network else '203.0.113.9',
                           'vnetConfiguration': {'infrastructureSubnetId': GROUP + '/providers/Microsoft.Network/virtualNetworks/'
                                                 + move.VNET + '/subnets/' + move.SUBNET} if network else None}}


def app(name, external, secrets, port, identity=None, registry=LOGIN, env=(), **extra):
    resource = {'id': GROUP + '/providers/Microsoft.App/containerApps/' + name, 'name': name, 'type': 'Microsoft.App/containerApps',
                'location': 'Italy North', 'tags': {'stack': 'uat'}, 'identity': identity or {'type': 'None'},
                'systemData': {'createdBy': 'example'},
                'properties': {'provisioningState': 'Succeeded', 'runningStatus': 'Running', 'managedEnvironmentId': ENVS + move.OLD_ENV,
                               'environmentId': ENVS + move.OLD_ENV, 'workloadProfileName': 'Consumption', 'outboundIpAddresses': ['203.0.113.50'],
                               'latestRevisionName': name + '--old', 'latestReadyRevisionName': name + '--old', 'latestRevisionFqdn': 'x',
                               'customDomainVerificationId': 'example-verification',
                               'configuration': {'activeRevisionsMode': 'Single', 'secrets': [{'name': secret} for secret in secrets],
                                                 'registries': [dict(registry)],
                                                 'ingress': {'external': external, 'targetPort': port, 'transport': 'auto',
                                                             'fqdn': name + '.' + move.OLD_ENV + '-example.italynorth.azurecontainerapps.io',
                                                             'traffic': [{'revisionName': name + '--old', 'weight': 100}],
                                                             'ipSecurityRestrictions': [], 'additionalPortMappings': None}},
                               'template': {'containers': [{'name': name, 'image': ACR + '/' + name + ':1', 'env': [dict(item) for item in env]}],
                                            'revisionSuffix': 'example-sha', 'scale': {'minReplicas': 1, 'maxReplicas': 1}}}}
    for key, value in extra.items():
        target = resource
        *parents, last = key.split('__')
        for parent in parents:
            target = target[parent]
        target[last] = value
    return resource


def own(principal):
    return {'type': 'SystemAssigned', 'principalId': principal, 'tenantId': 'example-tenant'}


def bank(**extra):
    return app(move.BANK, True, ['avispay-db-password', 'avispay-provider-stripe-secret-key', 'avispay-offline-key'], 80,
               identity=own('bank-principal'), registry={'server': ACR, 'identity': 'system'},
               env=[{'name': 'PGHOST', 'value': DATABASE}, {'name': 'PGPASSWORD', 'secretRef': 'avispay-db-password'}],
               properties__configuration__ingress__customDomains=[{'name': 'banking.example.test', 'bindingType': 'SniEnabled',
                                                                   'certificateId': ENVS + move.OLD_ENV + '/managedCertificates/example'},
                                                                  {'name': 'example-bank.test', 'bindingType': 'SniEnabled',
                                                                   'certificateId': ENVS + move.OLD_ENV + '/managedCertificates/apex'}], **extra)


def job(name):
    return {'id': GROUP + '/providers/Microsoft.App/jobs/' + name, 'name': name, 'location': 'Italy North',
            'properties': {'provisioningState': 'Succeeded', 'environmentId': ENVS + move.OLD_ENV, 'workloadProfileName': 'Consumption',
                           'configuration': {'triggerType': 'Manual', 'replicaTimeout': 5400, 'registries': [dict(LOGIN)],
                                             'secrets': [{'name': 'db-password'}, {'name': 'registry-password'}]},
                           'template': {'containers': [{'name': 'migrate', 'image': ACR + '/fineract:1'}]}}}


class FakeAzure:
    """Azure as the move sees it through az: resources by their path, every call kept in order."""

    def __init__(self, apps=None, jobs=None, firewall=True, fail=None, pull='may pull', roles=None):
        self.environments = {move.OLD_ENV: environment(move.OLD_ENV)}
        self.apps = {item['name']: item for item in apps or [
            app('genesis-iso-sandbox-uat', False, ['registry-password'], 8090, identity=own('iso-principal')),
            app('genesis-fineract-uat', False, ['db-password', 'registry-password'], 8080,
                env=[{'name': 'FINERACT_DEFAULT_TENANTDB_HOSTNAME', 'value': DATABASE}]),
            app('genesis-mifos-uat', True, ['registry-password'], 80), bank()]}
        self.jobs = {item['name']: item for item in (jobs if jobs is not None else [job('genesis-fineract-migrate')])}
        login = {'name': 'registry-password', 'value': SECRET_VALUES[3]}
        self.secrets = {'genesis-fineract-uat': [{'name': 'db-password', 'value': SECRET_VALUES[0]}, login],
                        'genesis-fineract-migrate': [{'name': 'db-password', 'value': SECRET_VALUES[0]}, login],
                        'genesis-iso-sandbox-uat': [login], 'genesis-mifos-uat': [login],
                        move.BANK: [{'name': 'avispay-db-password', 'value': SECRET_VALUES[0]},
                                    {'name': 'avispay-provider-stripe-secret-key', 'value': SECRET_VALUES[1]},
                                    {'name': 'avispay-offline-key', 'value': SECRET_VALUES[2]},
                                    {'name': 'vault-example', 'keyVaultUrl': 'https://example.vault.azure.net/secrets/x', 'identity': PULL, 'value': 'resolved'}]}
        # The roles each identity holds: the bank's and the ISO sandbox's own identities may pull from the registry.
        self.roles = roles if roles is not None else {'bank-principal': [(ACR_PULL, REGISTRY)], 'iso-principal': [(ACR_PULL, REGISTRY)]}
        if pull == 'may pull':
            self.roles.setdefault('pull-principal', [(ACR_PULL, REGISTRY)])
        self.pull = pull
        self.databases = {'genesis-fineract-uat-example': firewall, 'genesis-banking-pg-example': False}
        self.fail, self.calls, self.puts, self.network = fail or set(), [], [], {}
        # The resource group's Key Vaults by their name (the vault mode's).
        self.vaults = {}
        # True: an az that keeps a value given as @file as it is, instead of reading the file.
        self.literal = False
        # The environments' certificates by their path; drift: Azure changing more of an app than the domain taken off.
        self.certificates, self.drift = {}, False

    @staticmethod
    def error(code):
        return move.AzureError(('rest',), '{"error": {"code": "' + code + '", "message": "example"}}')

    def __call__(self, *args):
        self.calls.append(args)
        if args[:2] == ('account', 'show'):
            return SUB
        if args[:2] == ('provider', 'show'):
            versions = ['2024-03-01', '2026-07-01', '2026-09-02-preview']
            return [{'type': kind, 'versions': versions} for kind in ('containerApps', 'jobs', 'managedEnvironments', 'managedEnvironments/daprComponents')]
        if args[0] == 'rest':
            return self.rest(args)
        if args[0] == 'network':
            return self.net(args)
        if args[:3] == ('containerapp', 'env', 'create'):
            self.environments[move.NEW_ENV] = environment(move.NEW_ENV, network=True)
            return None
        if args[:3] == ('containerapp', 'env', 'delete'):
            name = args[args.index('-n') + 1]
            if any(item['properties']['environmentId'].rsplit('/', 1)[-1] == name for item in list(self.apps.values()) + list(self.jobs.values())):
                raise self.error('ManagedEnvironmentHasApps')
            del self.environments[name]
            for key in [key for key in self.certificates if key.startswith(ENVS + name + '/')]:
                del self.certificates[key]
            return None
        if args[:2] == ('containerapp', 'delete') or args[:3] == ('containerapp', 'job', 'delete'):
            name = args[args.index('-n') + 1]
            store = self.jobs if 'job' in args else self.apps
            if name not in store:
                raise self.error('ResourceNotFound')
            del store[name]
            return None
        if args[:3] == ('containerapp', 'hostname', 'add'):
            ingress = self.apps[args[args.index('-n') + 1]]['properties']['configuration']['ingress']
            ingress['customDomains'] = (ingress.get('customDomains') or []) + [{'name': args[args.index('--hostname') + 1], 'bindingType': 'Disabled'}]
            return None
        if args[:3] == ('containerapp', 'hostname', 'bind'):
            return None
        if args[:3] == ('containerapp', 'hostname', 'delete'):
            ingress = self.apps[args[args.index('-n') + 1]]['properties']['configuration']['ingress']
            ingress['customDomains'] = [item for item in ingress.get('customDomains') or [] if item['name'] != args[args.index('--hostname') + 1]]
            if self.drift:
                ingress['clientCertificateMode'] = 'accept'
            return None
        if args[:3] == ('containerapp', 'identity', 'assign'):
            self.apps[args[args.index('-n') + 1]]['identity'] = own('bank-principal-new')
            return copy.deepcopy(self.apps[args[args.index('-n') + 1]]['identity'])
        if args[:2] == ('containerapp', 'update'):
            container = self.apps[args[args.index('-n') + 1]]['properties']['template']['containers'][0]
            for pair in args[args.index('--set-env-vars') + 1:]:
                key, value = pair.split('=', 1)
                container['env'] = [item for item in container.get('env') or [] if item['name'] != key] + [{'name': key, 'value': value}]
            return None
        if args[:2] == ('keyvault', 'list'):
            return [{'name': name, 'id': vault['id'], 'tags': dict(vault['tags'])} for name, vault in self.vaults.items()]
        if args[:2] == ('keyvault', 'show'):
            return copy.deepcopy(self.vaults[args[args.index('-n') + 1]])
        if args[:2] == ('keyvault', 'create'):
            name = args[args.index('-n') + 1]
            self.vaults[name] = {'name': name, 'id': GROUP + '/providers/Microsoft.KeyVault/vaults/' + name, 'location': args[args.index('-l') + 1],
                                 'tags': dict([args[args.index('--tags') + 1].split('=', 1)]),
                                 'properties': {'vaultUri': 'https://' + name + '.vault.azure.net/', 'accessPolicies': [],
                                                'enableRbacAuthorization': args[args.index('--enable-rbac-authorization') + 1] == 'true'}}
            return copy.deepcopy(self.vaults[name])
        if args[:2] == ('keyvault', 'set-policy'):
            policies = self.vaults[args[args.index('-n') + 1]]['properties']['accessPolicies']
            principal = args[args.index('--object-id') + 1]
            policies[:] = [item for item in policies if item['objectId'] != principal] + [
                {'objectId': principal, 'permissions': {'secrets': list(args[args.index('--secret-permissions') + 1:])}}]
            return None
        if args[:3] in (('containerapp', 'secret', 'set'), ('containerapp', 'secret', 'remove')):
            store = self.secrets[args[args.index('-n') + 1]]
            if args[2] == 'remove':
                store[:] = [item for item in store if item['name'] != args[args.index('--secret-names') + 1]]
                return None
            name, value = args[args.index('--secrets') + 1].split('=', 1)
            if value.startswith('@') and not self.literal:
                self.secret_file, self.secret_mode = value[1:], stat.S_IMODE(os.stat(value[1:]).st_mode)
                with open(value[1:]) as handle:
                    value = handle.read().rstrip('\n')
            store[:] = [item for item in store if item['name'] != name] + [{'name': name, 'value': value}]
            return [{'name': item['name']} for item in store]
        raise AssertionError('unexpected az call: ' + repr(args))

    def net(self, args):
        name = args[args.index('-n') + 1]
        kind = ' '.join(arg for arg in args[1:4] if not arg.startswith('-'))
        if args[-1] == 'ipAddress':
            return '198.51.100.20'
        if 'show' in args:
            return self.network.get((kind.replace(' show', ''), name))
        if 'update' in args:
            return {'id': GROUP + '/providers/Microsoft.Network/virtualNetworks/' + move.VNET + '/subnets/' + name}
        self.network[(kind.replace(' create', ''), name)] = {'name': name}
        return {'name': name}

    def rest(self, args):
        method, url = args[2], args[4]
        path = url.split('https://management.azure.com', 1)[-1].split('?api-version=')[0].split('&api-version=')[0]
        assert 'api-version=2026-07-01' in url or 'api-version=202' in url, url
        body = None
        if '--body' in args:
            file = args[args.index('--body') + 1][1:]
            self.body_mode = stat.S_IMODE(os.stat(file).st_mode)
            with open(file) as handle:
                body = json.load(handle)
            self.body_files = getattr(self, 'body_files', []) + [file]
        tail = path.rsplit('/', 1)[-1]
        if method == 'get' and path.startswith(ENVS) and path.count('/') == ENVS.count('/'):
            if tail not in self.environments:
                raise self.error('ResourceNotFound')
            return copy.deepcopy(self.environments[tail])
        if method == 'get' and path.endswith('/daprComponents'):
            return {'value': []}
        if method == 'get' and path.endswith(('/certificates', '/managedCertificates')):
            return {'value': [copy.deepcopy(item) for key, item in self.certificates.items() if key.startswith(path + '/')]}
        if method == 'delete' and ('/certificates/' in path or '/managedCertificates/' in path):
            if path not in self.certificates:
                raise self.error('ResourceNotFound')
            del self.certificates[path]
            return None
        if method == 'get' and path.endswith('/providers/Microsoft.App/jobs'):
            return {'value': copy.deepcopy(list(self.jobs.values()))}
        if method == 'get' and path.endswith('/providers/Microsoft.App/containerApps'):
            return {'value': copy.deepcopy(list(self.apps.values()))}
        if method == 'get' and path.endswith('/flexibleServers'):
            return {'value': [{'name': name, 'id': GROUP + '/providers/Microsoft.DBforPostgreSQL/flexibleServers/' + name} for name in self.databases]}
        if method == 'get' and path.endswith('/firewallRules'):
            azure = self.databases[path.split('/')[-2]]
            return {'value': [{'properties': {'startIpAddress': '0.0.0.0', 'endIpAddress': '0.0.0.0'}}] if azure else
                    [{'properties': {'startIpAddress': '198.51.100.7', 'endIpAddress': '198.51.100.7'}}]}
        if method == 'get' and path.endswith('/registries'):
            return {'value': [{'id': REGISTRY, 'name': 'genesisbankingacr', 'properties': {'loginServer': ACR}}]}
        if method == 'get' and path.endswith('/userAssignedIdentities/' + move.PULL_IDENTITY):
            if not self.pull:
                raise self.error('ResourceNotFound')
            return {'id': PULL, 'name': move.PULL_IDENTITY, 'properties': {'principalId': 'pull-principal'}}
        if method == 'get' and '/roleAssignments' in path:
            principal = url.split('%27')[1]
            return {'value': [{'properties': {'roleDefinitionId': '/subscriptions/' + SUB + '/providers/Microsoft.Authorization/roleDefinitions/' + role,
                                              'scope': scope, 'principalId': principal}} for role, scope in self.roles.get(principal, [])]}
        store = self.jobs if '/Microsoft.App/jobs/' in path else self.apps
        name = path.split('/')[-2] if tail == 'listSecrets' else tail
        if method == 'post' and tail == 'listSecrets':
            return {'value': copy.deepcopy(self.secrets.get(name, []))}
        if method == 'put':
            self.puts.append((name, body))
            if (name, body['properties']['environmentId'].rsplit('/', 1)[-1]) in self.fail:
                raise self.error('InvalidParameterValueInContainerTemplate')
            resource = copy.deepcopy(body)
            resource.update(id=path, name=name)
            properties = resource['properties']
            properties.update(provisioningState='Succeeded', runningStatus='Running', latestRevisionName=name + '--new',
                              latestReadyRevisionName=name + '--new', customDomainVerificationId='example-verification')
            ingress = properties['configuration'].get('ingress')
            if ingress:
                ingress['fqdn'] = name + '.' + self.environments[properties['environmentId'].rsplit('/', 1)[-1]]['properties']['defaultDomain']
            store[name] = resource
            return copy.deepcopy(resource)
        if method == 'get' and name in store:
            return copy.deepcopy(store[name])
        raise AssertionError('unexpected Azure call: ' + method + ' ' + path)

    def writes(self):
        return [call for call in self.calls if call[0] != 'rest' and any(word in call for word in ('create', 'update', 'delete', 'add', 'bind', 'set', 'remove'))
                or call[0] == 'rest' and call[2] in ('put', 'delete', 'patch')]


class Ready:
    def __init__(self, url, timeout=None):
        self.url = url

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self, size=-1):
        if self.url.endswith('/healthz'):
            return json.dumps({'status': 'ok', 'release': 'b' * 40}).encode()
        if self.url.endswith(move.MIFOS_HEALTH):
            return json.dumps({'status': 'UP'}).encode()
        return json.dumps({'status': 'ready', 'release': 'a' * 40}).encode()


class MoveTests(unittest.TestCase):
    def run_move(self, mode, azure, expect_exit=False, hostname='', opener=Ready):
        output, summary = io.StringIO(), Path(self.tmp) / 'summary.md'
        with patch.object(move, 'az', azure), patch.object(move.time, 'sleep', lambda seconds: None), \
                patch.object(move.urllib.request, 'urlopen', opener), patch.dict(os.environ, {'GITHUB_STEP_SUMMARY': str(summary)}), \
                contextlib.redirect_stdout(output):
            if expect_exit:
                with self.assertRaises(SystemExit):
                    move.main(mode, hostname)
            else:
                move.main(mode, hostname)
        text = output.getvalue() + summary.read_text()
        summary.unlink()
        for value in SECRET_VALUES + ('resolved',):
            self.assertNotIn(value, text)
        return text

    def setUp(self):
        self.tmp = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def test_plan_reads_and_reports_and_changes_nothing(self):
        azure = FakeAzure()
        text = self.run_move('plan', azure)
        self.assertEqual(azure.writes(), [])
        self.assertFalse([call for call in azure.calls if call[0] == 'rest' and call[2] == 'post'], 'plan reads no secret values')
        moves = [line.split(': ')[1].split(' ')[1] for line in text.splitlines() if line.startswith('Moves: ')]
        self.assertEqual(moves, ['genesis-fineract-migrate', 'genesis-fineract-uat', 'genesis-iso-sandbox-uat', 'genesis-mifos-uat', move.BANK])
        self.assertIn("Azure's default network, where no TCP port opens to the outside", text)
        self.assertIn('Moves: app genesis-banking-uat: external auto port 80; identity SystemAssigned; secrets 3 (0 from Key Vault); IP rules 0;'
                      ' profile Consumption; opens port 8443 to the outside', text)
        # The plan's findings, answered: the bank pulls with the pull identity; the ISO sandbox's own right to pull is not
        # what it pulls with; the database the apps do not use is no reason to stop.
        self.assertIn('genesis-banking-uat pulls from ' + ACR + ' with genesis-banking-uat-pull instead of its own identity.', text)
        self.assertIn('Custom domain banking.example.test on genesis-banking-uat: after the move ChatGPT points its DNS to the new address apply'
                      ' gives, then it is bound again (bind).', text)
        self.assertIn('Database genesis-fineract-uat-example: stays as it is; used by genesis-fineract-uat, genesis-banking-uat and lets Azure services in.', text)
        self.assertIn("Database genesis-banking-pg-example: stays as it is; not used by the test server's apps.", text)
        self.assertIn('Nothing was changed.', text)
        self.assertNotIn('STOP', text)

    def test_apply_makes_the_network_first_then_moves_each_app_with_its_settings_and_opens_8443_on_the_bank(self):
        azure = FakeAzure()
        text = self.run_move('apply', azure)
        writes = [' '.join(itertools.takewhile(lambda arg: not arg.startswith('-'), call)) if call[0] != 'rest'
                  else call[2] + ' ' + call[4].split('?')[0].rsplit('/', 1)[-1] for call in azure.writes()]
        self.assertEqual(writes[:5], ['network vnet create', 'network public-ip create', 'network nat gateway create', 'network vnet subnet update', 'containerapp env create'])
        self.assertEqual(writes[5:], ['containerapp job delete', 'put genesis-fineract-migrate', 'containerapp delete', 'put genesis-fineract-uat',
                                      'containerapp delete', 'put genesis-iso-sandbox-uat', 'containerapp delete', 'put genesis-mifos-uat',
                                      'containerapp delete', 'put ' + move.BANK])
        subnet = next(call for call in azure.calls if call[:4] == ('network', 'vnet', 'subnet', 'update'))
        self.assertIn('Microsoft.App/environments', subnet)
        self.assertEqual(subnet[subnet.index('--nat-gateway') + 1], move.NAT)
        create = next(call for call in azure.calls if call[:3] == ('containerapp', 'env', 'create'))
        self.assertEqual(create[create.index('-l') + 1], 'italynorth')
        self.assertEqual(create[create.index('--internal-only') + 1], 'false')
        for call in azure.calls:
            if call[0] == 'network' and 'create' in call:
                self.assertEqual(call[call.index('-l') + 1], 'italynorth')
        bodies = dict(azure.puts)
        for name, body in bodies.items():
            properties = body['properties']
            self.assertEqual(properties['environmentId'], ENVS + move.NEW_ENV)
            self.assertEqual(properties['workloadProfileName'], 'Consumption')
            for key in move.READ_ONLY:
                self.assertNotIn(key, properties)
            self.assertNotIn('id', body)
            self.assertNotIn('systemData', body)
            self.assertNotIn('revisionSuffix', properties['template'])
        bank = bodies[move.BANK]['properties']['configuration']
        self.assertEqual(bank['ingress']['additionalPortMappings'], [{'external': True, 'targetPort': 8443, 'exposedPort': 8443}])
        self.assertEqual(bank['ingress']['traffic'], [{'latestRevision': True, 'weight': 100}])
        self.assertNotIn('fqdn', bank['ingress'])
        self.assertNotIn('customDomains', bank['ingress'])
        self.assertEqual(bank['secrets'], [{'name': 'avispay-db-password', 'value': SECRET_VALUES[0]},
                                           {'name': 'avispay-provider-stripe-secret-key', 'value': SECRET_VALUES[1]},
                                           {'name': 'avispay-offline-key', 'value': SECRET_VALUES[2]},
                                           {'name': 'vault-example', 'keyVaultUrl': 'https://example.vault.azure.net/secrets/x', 'identity': PULL}])
        # The bank pulls with the test server's pull identity, its own identity kept (the plan's finding).
        self.assertEqual(bank['registries'], [{'server': ACR, 'identity': PULL}])
        self.assertEqual(bodies[move.BANK]['identity'], {'type': 'SystemAssigned,UserAssigned', 'userAssignedIdentities': {PULL: {}}})
        self.assertEqual(bodies[move.BANK]['tags'], {'stack': 'uat'})
        # The other apps pull as before, with their registry login.
        for name in ('genesis-iso-sandbox-uat', 'genesis-fineract-uat', 'genesis-mifos-uat'):
            self.assertIsNone(bodies[name]['properties']['configuration']['ingress']['additionalPortMappings'])
            self.assertEqual(bodies[name]['properties']['configuration']['registries'], [LOGIN])
        self.assertEqual(bodies['genesis-iso-sandbox-uat']['identity'], {'type': 'SystemAssigned'})
        self.assertNotIn('identity', bodies['genesis-fineract-uat'])
        self.assertEqual(bodies['genesis-fineract-migrate']['properties']['configuration']['secrets'],
                         [{'name': 'db-password', 'value': SECRET_VALUES[0]}, {'name': 'registry-password', 'value': SECRET_VALUES[3]}])
        # The secrets' file was private while it existed and is gone.
        self.assertEqual(azure.body_mode, 0o600)
        self.assertFalse(any(os.path.exists(file) for file in azure.body_files))
        self.assertIn('Environment genesis-banking-uat-net ready: addresses *.genesis-banking-uat-net-example.italynorth.azurecontainerapps.io, '
                      'incoming address 203.0.113.10, outgoing address 198.51.100.20.', text)
        self.assertIn('Port 8443 open to the outside on genesis-banking-uat.', text)
        self.assertIn('Bank app ready at https://genesis-banking-uat.genesis-banking-uat-net-example.italynorth.azurecontainerapps.io', text)
        # What ChatGPT sets for the custom domain (the bank owner: "ChatGPT does the DNS"), then bind.
        self.assertIn('DNS for ChatGPT: banking.example.test CNAME genesis-banking-uat.genesis-banking-uat-net-example.italynorth.azurecontainerapps.io;'
                      ' asuid.banking.example.test TXT example-verification. Then: bind banking.example.test.', text)
        # A domain's own name is reached by an A record to the environment's address (review finding).
        self.assertIn('DNS for ChatGPT: example-bank.test A 203.0.113.10; asuid.example-bank.test TXT example-verification. Then: bind example-bank.test.', text)
        self.assertIn('The old environment genesis-banking-uat-env stays, empty, until the owner says to delete it.', text)
        # Run again: everything is there, nothing moves twice.
        before = len(azure.writes())
        again = self.run_move('apply', azure)
        self.assertIn('Moved already: app ' + move.BANK, again)
        self.assertEqual(len(azure.writes()), before + 1, 'only the subnet is set again')

    def test_without_the_pull_identity_s_right_the_bank_pulls_with_the_registry_login_of_the_other_apps(self):
        for pull in (None, 'without right'):
            with self.subTest(pull=pull):
                azure = FakeAzure(pull=pull)
                plan = self.run_move('plan', azure)
                self.assertIn('genesis-banking-uat pulls from ' + ACR + ' with the registry login genesis-fineract-migrate pulls with instead of its own identity.', plan)
                self.assertNotIn('STOP', plan)
                self.run_move('apply', azure)
                bank = dict(azure.puts)[move.BANK]
                self.assertEqual(bank['properties']['configuration']['registries'],
                                 [{'server': ACR, 'username': 'genesisbankingacr', 'passwordSecretRef': 'uat-registry-pull'}])
                self.assertEqual(bank['properties']['configuration']['secrets'][-1], {'name': 'uat-registry-pull', 'value': SECRET_VALUES[3]})
                self.assertEqual(bank['identity'], {'type': 'SystemAssigned'})

    def test_an_app_that_does_not_come_up_in_the_new_environment_puts_back_all_that_moved_in_the_run(self):
        # Review finding: the bank calls Fineract by its short name, which reaches only within one environment - the
        # bank alone put back, with Fineract moved before it, would be cut off. Everything moved in the run goes back.
        names = ['genesis-fineract-migrate', 'genesis-fineract-uat', 'genesis-iso-sandbox-uat', 'genesis-mifos-uat', move.BANK]
        for failing in ('genesis-fineract-uat', move.BANK):
            with self.subTest(failing=failing):
                azure = FakeAzure(fail={(failing, move.NEW_ENV)})
                text = self.run_move('apply', azure, expect_exit=True)
                moved = names[:names.index(failing) + 1]
                backs = azure.puts[len(moved):]
                self.assertEqual([name for name, _ in backs], list(reversed(moved)))
                for name, body in backs:
                    self.assertEqual(body['properties']['environmentId'], ENVS + move.OLD_ENV)
                    self.assertEqual(body['properties']['workloadProfileName'], 'Consumption')
                    self.assertIn('Put back: ' + ('job ' if name.endswith('migrate') else 'app ') + name + ' runs in genesis-banking-uat-env as before.', text)
                self.assertEqual(dict(backs)['genesis-fineract-uat']['properties']['configuration']['secrets'],
                                 [{'name': 'db-password', 'value': SECRET_VALUES[0]}, {'name': 'registry-password', 'value': SECRET_VALUES[3]}])
                if failing == move.BANK:
                    # Put back, the bank pulls with the pull identity too: its own old identity went with the old app.
                    self.assertEqual(dict(backs)[move.BANK]['properties']['configuration']['registries'], [{'server': ACR, 'identity': PULL}])
                self.assertIn('Not moved (Azure rest failed: InvalidParameterValueInContainerTemplate): what moved in this run goes back as it was.', text)
                for resource in list(azure.apps.values()) + list(azure.jobs.values()):
                    self.assertEqual(resource['properties']['environmentId'], ENVS + move.OLD_ENV, resource['name'])
                self.assertEqual(set(azure.apps) | set(azure.jobs), set(names))
                self.assertNotIn('Port 8443 open', text)
                self.assertNotIn('DNS for ChatGPT', text)

    def test_a_bank_that_does_not_answer_at_its_new_address_puts_everything_back(self):
        class Starting(Ready):
            def read(self, size=-1):
                return json.dumps({'status': 'starting'}).encode()
        azure = FakeAzure()
        output, summary = io.StringIO(), Path(self.tmp) / 'summary.md'
        with patch.object(move, 'WAIT', 0), patch.object(move.urllib.request, 'urlopen', Starting), patch.object(move, 'az', azure), \
                patch.object(move.time, 'sleep', lambda seconds: None), patch.dict(os.environ, {'GITHUB_STEP_SUMMARY': str(summary)}), \
                contextlib.redirect_stdout(output), self.assertRaises(SystemExit):
            move.main('apply')
        text = output.getvalue()
        self.assertIn('Port 8443 open to the outside on genesis-banking-uat.', text)
        self.assertIn('Not moved (The bank app did not answer ready at its new address.): what moved in this run goes back as it was.', text)
        for resource in list(azure.apps.values()) + list(azure.jobs.values()):
            self.assertEqual(resource['properties']['environmentId'], ENVS + move.OLD_ENV, resource['name'])
        for value in SECRET_VALUES:
            self.assertNotIn(value, text)

    def test_what_the_move_can_not_carry_over_stops_it_before_any_change(self):
        kept_out = dict(apps=[bank()], jobs=[], pull=None)
        cases = {
            'Not known as part of the test server, so not moved blind: app example-other-app.':
                dict(apps=[bank(), app('example-other-app', True, [], 80)]),
            'genesis-banking-uat pulls its images from ' + ACR + ' with its own identity, and neither genesis-banking-uat-pull nor a registry'
            ' login of the test server may pull from there in its place.': kept_out,
            'genesis-banking-uat has its own Azure identity in use (avispay-db-password); a moved app gets a new identity without those rights.':
                dict(apps=[bank(properties__configuration__secrets=[{'name': 'avispay-db-password', 'keyVaultUrl': 'https://example.vault.azure.net/secrets/x',
                                                                     'identity': 'system'}])]),
            'genesis-banking-uat has its own Azure identity in use (role at example-vault); a moved app gets a new identity without those rights.':
                dict(roles={'bank-principal': [(ACR_PULL, REGISTRY), ('4633458b-17de-408a-b874-0445c86b69e6',
                                                                       GROUP + '/providers/Microsoft.KeyVault/vaults/example-vault')]}),
            'genesis-banking-uat uses the environment storage files, which is not carried over.':
                dict(apps=[bank(properties__template__volumes=[{'name': 'data', 'storageType': 'AzureFile', 'storageName': 'files'}])]),
            'The bank app is not reachable from outside, so its port 8443 can not be either.':
                dict(apps=[bank(properties__configuration__ingress__external=False)]),
            'The database genesis-fineract-uat-example (used by genesis-fineract-uat, genesis-banking-uat) does not let Azure services in: the new'
            ' outgoing address must be allowed first.': dict(firewall=False),
            'genesis-banking-uat runs on workload profile D4, which the new environment does not have.':
                dict(apps=[bank(properties__workloadProfileName='D4')]),
        }
        for problem, setup in cases.items():
            with self.subTest(problem=problem[:50]):
                azure = FakeAzure(**copy.deepcopy(setup))
                text = self.run_move('apply', azure, expect_exit=True)
                self.assertIn('STOP: ' + problem, text)
                self.assertIn('FAILED: Stopped before any change.', text)
                self.assertEqual(azure.writes(), [])

    def test_a_database_named_only_in_a_secret_is_found_by_apply_and_its_password_is_not_shown(self):
        azure = FakeAzure()
        azure.secrets[move.BANK].append({'name': 'other-database-url', 'value': 'postgres://example:' + SECRET_VALUES[4]
                                         + '@genesis-banking-pg-example.postgres.database.azure.com:5432/example'})
        self.assertNotIn('STOP', self.run_move('plan', azure))
        text = self.run_move('apply', azure, expect_exit=True)
        self.assertIn('STOP: The database genesis-banking-pg-example (used by genesis-banking-uat) does not let Azure services in: the new outgoing'
                      ' address must be allowed first.', text)
        self.assertEqual(azure.writes(), [])

    def test_bind_binds_a_custom_domain_on_the_moved_bank_with_a_managed_certificate(self):
        azure = FakeAzure()
        self.assertIn('FAILED: The bank app is not in the new environment yet: run apply first.',
                      self.run_move('bind', azure, expect_exit=True, hostname='banking.example.test'))
        self.assertIn('FAILED: Not a domain name: banking example', self.run_move('bind', azure, expect_exit=True, hostname='banking example'))
        self.assertEqual(azure.writes(), [])
        self.run_move('apply', azure)
        before = len(azure.calls)
        text = self.run_move('bind', azure, hostname='Banking.Example.Test')
        calls = [call for call in azure.calls[before:] if call[0] == 'containerapp']
        self.assertEqual(calls, [('containerapp', 'hostname', 'add', '-g', move.RG, '-n', move.BANK, '--hostname', 'banking.example.test'),
                                 ('containerapp', 'hostname', 'bind', '-g', move.RG, '-n', move.BANK, '--hostname', 'banking.example.test',
                                  '--environment', move.NEW_ENV, '--validation-method', 'CNAME')])
        self.assertIn('Bound: https://banking.example.test on genesis-banking-uat, with a certificate Azure manages.', text)
        # A domain already on the app is only bound.
        before = len(azure.calls)
        self.run_move('bind', azure, hostname='banking.example.test')
        self.assertEqual([call[2] for call in azure.calls[before:] if call[0] == 'containerapp'], ['bind'])
        # A domain's own name is checked over HTTP, a subdomain by its CNAME (review finding).
        before = len(azure.calls)
        self.run_move('bind', azure, hostname='example-bank.test')
        bind = [call for call in azure.calls[before:] if call[:3] == ('containerapp', 'hostname', 'bind')][0]
        self.assertEqual(bind[bind.index('--validation-method') + 1], 'HTTP')
        self.assertEqual([move.apex(name) for name in ('avis.exchange', 'example.co.uk', 'banking.avis.exchange', 'bank.example.co.uk', 'bank.avispay.online')],
                         [True, True, False, False, False])

    def test_listener_needs_the_moved_bank_under_its_own_name(self):
        azure = FakeAzure()
        self.assertIn('FAILED: The bank app is not in the new environment yet: run apply first.', self.run_move('listener', azure, expect_exit=True))
        self.run_move('apply', azure)
        self.assertIn('FAILED: bank.avispay.online is not bound to the bank app yet: bind it first.', self.run_move('listener', azure, expect_exit=True))
        self.assertFalse([call for call in azure.calls if call[:2] == ('containerapp', 'secret')])

    def test_listener_makes_the_certificate_of_8443_once_into_the_bank_s_secret_and_never_shows_its_key(self):
        # The bank owner: "First register the 8443 ports", then "lets just register a new environment".
        azure = FakeAzure()
        self.run_move('apply', azure)
        self.run_move('bind', azure, hostname='bank.avispay.online')
        text = self.run_move('listener', azure)
        sets = [call for call in azure.calls if call[:3] == ('containerapp', 'secret', 'set')]
        self.assertEqual([call[3:8] for call in sets], [('-g', move.RG, '-n', move.BANK, '--secrets')])
        # The value comes from a private file, never from the command line, and the file is gone after.
        self.assertTrue(sets[0][8].startswith('avis-connector-listener=@'))
        self.assertEqual(azure.secret_mode, 0o600)
        self.assertFalse(os.path.exists(os.path.dirname(azure.secret_file)))
        made = json.loads(next(item['value'] for item in azure.secrets[move.BANK] if item['name'] == 'avis-connector-listener'))
        self.assertIn('-----BEGIN PRIVATE KEY-----', made['key'])
        # Nothing in the output is encoded but the public certificate: no form of the key can be there.
        self.assertNotIn('PRIVATE KEY', text)
        self.assertEqual(re.findall(r'[A-Za-z0-9+/=]{40,}', text.replace(made['cert'], '')), [])
        # A certificate for bank.avispay.online that a TLS server takes with its key; its public part and fingerprint are
        # in the run's summary for the peer banks.
        facts = subprocess.run(['openssl', 'x509', '-noout', '-fingerprint', '-sha256', '-ext', 'subjectAltName,basicConstraints'],
                               input=made['cert'], capture_output=True, text=True, check=True).stdout
        self.assertIn('DNS:bank.avispay.online', facts)
        self.assertIn('CA:FALSE', facts)
        fingerprint = facts.split('Fingerprint=')[1].split()[0]
        self.assertIn('Made: the certificate of port 8443, CN = bank.avispay.online, valid to ', text)
        self.assertIn('SHA-256 ' + fingerprint + '.', text)
        self.assertIn('```\n' + made['cert'] + '```', text)
        for name in ('cert', 'key'):
            Path(self.tmp, name + '.pem').write_text(made[name])
        move.ssl.SSLContext(move.ssl.PROTOCOL_TLS_SERVER).load_cert_chain(str(Path(self.tmp, 'cert.pem')), str(Path(self.tmp, 'key.pem')))
        # Run again: the certificate peer banks trust is never replaced, only shown again.
        before = len(azure.calls)
        text = self.run_move('listener', azure)
        self.assertFalse([call for call in azure.calls[before:] if call[:2] == ('containerapp', 'secret')])
        self.assertIn('The certificate of port 8443 is in place already (CN = bank.avispay.online, valid to ', text)
        self.assertIn('SHA-256 ' + fingerprint + '): nothing changed.', text)
        self.assertIn('```\n' + made['cert'] + '```', text)

    def test_a_listener_certificate_that_did_not_arrive_as_made_is_taken_out_and_another_secret_is_left_alone(self):
        azure = FakeAzure()
        self.run_move('apply', azure)
        self.run_move('bind', azure, hostname='bank.avispay.online')
        azure.literal = True
        self.assertIn('FAILED: The certificate of port 8443 did not arrive in Azure as made; it was taken out again.',
                      self.run_move('listener', azure, expect_exit=True))
        self.assertNotIn('avis-connector-listener', [item['name'] for item in azure.secrets[move.BANK]])
        azure.secrets[move.BANK].append({'name': 'avis-connector-listener', 'value': 'example-not-a-certificate'})
        before = len(azure.calls)
        self.assertIn('FAILED: The secret avis-connector-listener is on the bank app but holds no listening certificate: nothing changed.',
                      self.run_move('listener', azure, expect_exit=True))
        self.assertFalse([call for call in azure.calls[before:] if call[:2] == ('containerapp', 'secret')])

    def test_vault_makes_the_key_vault_of_the_peer_logins_once_with_the_bank_app_s_own_identity_and_reads_no_secret(self):
        # The bank owner: the register's login details are "stored only in Azure Key Vault"; the bank app "gets write permission
        # there".
        azure = FakeAzure()
        text = self.run_move('vault', azure)
        name = 'gbank-peers-' + move.hashlib.sha256((SUB + '/' + move.RG).encode()).hexdigest()[:8]
        self.assertEqual(list(azure.vaults), [name])
        vault = azure.vaults[name]
        self.assertEqual((vault['location'], vault['tags'], vault['properties']['enableRbacAuthorization']), ('Italy North', {'purpose': 'fin-peer-logins'}, False))
        # The bank app's own identity, and only the secrets' get, list and set.
        self.assertEqual(vault['properties']['accessPolicies'], [{'objectId': 'bank-principal', 'permissions': {'secrets': ['get', 'list', 'set']}}])
        self.assertFalse([call for call in azure.calls if call[:3] == ('containerapp', 'identity', 'assign')])
        env = azure.apps[move.BANK]['properties']['template']['containers'][0]['env']
        self.assertIn({'name': 'AVIS_PEER_VAULT', 'value': 'https://' + name + '.vault.azure.net/'}, env)
        self.assertIn('Made: the Key Vault ' + name + " for the peer banks' logins.", text)
        self.assertIn("The bank app keeps and reads the peer banks' logins in https://" + name + '.vault.azure.net/ (secrets: get, list, set), as AVIS_PEER_VAULT.', text)
        # Nothing is read from a vault, and no secret of the bank app.
        self.assertFalse([call for call in azure.calls if call[:2] == ('keyvault', 'secret') or call[0] == 'rest' and call[2] == 'post'])
        # Run again: the same vault, nothing made twice, the app's setting not written again.
        before = len(azure.calls)
        text = self.run_move('vault', azure)
        self.assertEqual(list(azure.vaults), [name])
        self.assertFalse([call for call in azure.calls[before:] if call[:2] in (('keyvault', 'create'), ('containerapp', 'update'))])
        self.assertNotIn('Made:', text)

    def test_vault_gives_a_bank_app_without_an_identity_its_own_and_refuses_a_vault_on_azure_roles(self):
        without = bank()
        without['identity'] = {'type': 'None'}
        azure = FakeAzure(apps=[without])
        self.run_move('vault', azure)
        self.assertEqual([call[:3] for call in azure.calls if call[:3] == ('containerapp', 'identity', 'assign')], [('containerapp', 'identity', 'assign')])
        vault = next(iter(azure.vaults.values()))
        self.assertEqual(vault['properties']['accessPolicies'][0]['objectId'], 'bank-principal-new')
        # A vault of that purpose taking Azure roles is never changed to access policies here.
        vault['properties']['enableRbacAuthorization'] = True
        before = len(azure.calls)
        self.assertIn('takes Azure roles, not access policies: nothing changed.', self.run_move('vault', azure, expect_exit=True))
        self.assertFalse([call for call in azure.calls[before:] if call[:2] in (('keyvault', 'set-policy'), ('containerapp', 'update'))])

    # The bank owner, of the old environment's address: "we should remove that totally as it is obsolete", "Remove
    # banking.avis.exchange that has nothing in", and "be carefully for not damaging new systems when something is still connected".
    def after_the_move(self):
        """The test server as it is now: moved, bank.avispay.online bound with its certificate, banking.avis.exchange added
        but never bound, a certificate of it in each environment, and an obsolete app left in the old environment."""
        azure = FakeAzure()
        self.run_move('apply', azure)
        ingress = azure.apps[move.BANK]['properties']['configuration']['ingress']
        ingress['customDomains'] = [{'name': 'bank.avispay.online', 'bindingType': 'SniEnabled', 'certificateId': ENVS + move.NEW_ENV + '/managedCertificates/bank'},
                                    {'name': 'banking.avis.exchange', 'bindingType': 'Disabled'}]
        ingress['clientCertificateMode'] = 'ignore'
        for env, name, subject in ((move.NEW_ENV, 'bank', 'bank.avispay.online'), (move.NEW_ENV, 'banking', 'banking.avis.exchange'),
                                   (move.OLD_ENV, 'old-banking', 'banking.avis.exchange')):
            path = ENVS + env + '/managedCertificates/' + name
            azure.certificates[path] = {'id': path, 'name': name, 'properties': {'subjectName': subject}}
        azure.apps['genesis-old-tools'] = app('genesis-old-tools', True, ['registry-password'], 80)
        azure.secrets['genesis-old-tools'] = [{'name': 'registry-password', 'value': SECRET_VALUES[3]}]
        return azure

    def test_survey_old_reads_what_is_left_of_the_old_environment_and_changes_nothing(self):
        azure = self.after_the_move()
        writes, before = len(azure.writes()), len(azure.calls)
        text = self.run_move('survey-old', azure)
        self.assertEqual(azure.writes()[writes:], [])
        self.assertFalse([call for call in azure.calls[before:] if call[0] == 'rest' and call[2] == 'post'], 'survey-old reads no secret value')
        old = move.OLD_ENV + '-example.italynorth.azurecontainerapps.io'
        for line in ('Old environment genesis-banking-uat-env: addresses *.' + old + ', incoming address 203.0.113.9.',
                     'Left in it: app genesis-old-tools at genesis-old-tools.' + old + '.',
                     'Certificate of the old environment: old-banking (banking.avis.exchange).',
                     'banking.avis.exchange on app genesis-banking-uat: binding Disabled, no certificate.',
                     'Certificate of banking.avis.exchange in genesis-banking-uat-net: banking.',
                     'Stays as it is: the bank app genesis-banking-uat with bank.avispay.online, its ports and its client-certificate setting (ignore).',
                     'Secret values are looked at only by remove-old, before it changes anything, and never shown.',
                     'Nothing was changed.'):
            self.assertIn(line, text)
        self.assertNotIn('STOP', text)

    def test_remove_old_stops_before_any_change_while_anything_new_still_reaches_the_old_environment(self):
        old = move.OLD_ENV + '-example.italynorth.azurecontainerapps.io'
        def setting(azure):
            container = azure.apps['genesis-mifos-uat']['properties']['template']['containers'][0]
            container['env'] = container['env'] + [{'name': 'OLD_TOOLS_URL', 'value': 'https://genesis-old-tools.' + old}]
        def secret(azure):
            azure.secrets[move.BANK].append({'name': 'old-tools-link', 'value': 'https://example:' + SECRET_VALUES[4] + '@genesis-old-tools.' + old})
        def certificate(azure):
            domain = azure.apps[move.BANK]['properties']['configuration']['ingress']['customDomains'][0]
            domain['certificateId'] = ENVS + move.OLD_ENV + '/managedCertificates/old-banking'
        # survey-old shows what it sees without reading a secret value; remove-old reads the secrets too, and shows none.
        cases = {'app genesis-mifos-uat: its setting OLD_TOOLS_URL names the old environment.': (setting, True),
                 'app genesis-banking-uat: its secret old-tools-link names the old environment.': (secret, False),
                 'app genesis-banking-uat: its domain bank.avispay.online holds a certificate of the old environment.': (certificate, True)}
        for link, (change, seen) in cases.items():
            with self.subTest(link=link[:50]):
                azure = self.after_the_move()
                change(azure)
                writes = len(azure.writes())
                self.assertEqual('STOP: still connected - ' + link in self.run_move('survey-old', azure), seen)
                text = self.run_move('remove-old', azure, expect_exit=True)
                self.assertIn('STOP: still connected - ' + link, text)
                self.assertIn('FAILED: Stopped before any change: something of the new system still reaches the old environment.', text)
                self.assertEqual(azure.writes()[writes:], [])
                self.assertIn(move.OLD_ENV, azure.environments)

    def test_remove_old_changes_nothing_while_the_bank_does_not_answer(self):
        class Down(Ready):
            def read(self, size=-1):
                return json.dumps({'status': 'starting'}).encode()
        azure = self.after_the_move()
        writes = len(azure.writes())
        with patch.object(move, 'WAIT', 0):
            text = self.run_move('remove-old', azure, expect_exit=True, opener=Down)
        self.assertIn('FAILED: bank.avispay.online did not answer.', text)
        self.assertEqual(azure.writes()[writes:], [])

    def test_remove_old_takes_banking_avis_exchange_off_the_bank_then_deletes_what_is_left_and_the_old_environment(self):
        azure = self.after_the_move()
        bank = copy.deepcopy(azure.apps[move.BANK])
        writes = len(azure.writes())
        text = self.run_move('remove-old', azure)
        done = [call if call[0] != 'rest' else ('rest', call[2], call[4].split('https://management.azure.com', 1)[-1].split('?')[0])
                for call in azure.writes()[writes:]]
        self.assertEqual(done, [('containerapp', 'hostname', 'delete', '-g', move.RG, '-n', move.BANK, '--hostname', 'banking.avis.exchange', '--yes'),
                                ('rest', 'delete', ENVS + move.NEW_ENV + '/managedCertificates/banking'),
                                ('containerapp', 'delete', '-g', move.RG, '-n', 'genesis-old-tools', '--yes'),
                                ('containerapp', 'env', 'delete', '-g', move.RG, '-n', move.OLD_ENV, '--yes')])
        # The bank keeps all else: bank.avispay.online with its certificate, its ports and its client-certificate setting.
        ingress = bank['properties']['configuration']['ingress']
        ingress['customDomains'] = ingress['customDomains'][:1]
        self.assertEqual(azure.apps[move.BANK], bank)
        self.assertEqual(sorted(azure.certificates), [ENVS + move.NEW_ENV + '/managedCertificates/bank'])
        self.assertNotIn(move.OLD_ENV, azure.environments)
        self.assertEqual(sorted(azure.apps), ['genesis-banking-uat', 'genesis-fineract-uat', 'genesis-iso-sandbox-uat', 'genesis-mifos-uat'])
        self.assertEqual(sorted(azure.jobs), ['genesis-fineract-migrate'])
        for line in ('Removed: banking.avis.exchange from app genesis-banking-uat; all else of it is as it was.',
                     'Deleted: the certificate banking of banking.avis.exchange.',
                     'Deleted: app genesis-old-tools of the old environment.',
                     'Deleted: the old environment genesis-banking-uat-env and its addresses *.' + move.OLD_ENV + '-example.italynorth.azurecontainerapps.io.',
                     "ChatGPT's part: the DNS records of banking.avis.exchange (the bank owner: \"ChatGPT does the DNS\")."):
            self.assertIn(line, text)
        # The bank answers before, between and after (each line is in the output and in the run's summary).
        self.assertEqual(text.count('bank.avispay.online answers (release ' + 'b' * 40 + ').'), 3 * 2)
        # Run again: nothing is left to do, and nothing changes.
        writes = len(azure.writes())
        text = self.run_move('remove-old', azure)
        self.assertEqual(azure.writes()[writes:], [])
        self.assertIn('The old environment genesis-banking-uat-env is gone already.', text)
        self.assertIn('banking.avis.exchange is bound nowhere.', text)

    def test_a_bank_changed_in_more_than_banking_avis_exchange_stops_the_removal_there(self):
        azure = self.after_the_move()
        azure.drift = True
        writes = len(azure.writes())
        text = self.run_move('remove-old', azure, expect_exit=True)
        self.assertIn('FAILED: genesis-banking-uat changed in more than banking.avis.exchange: nothing more is removed.', text)
        self.assertEqual([call[:3] for call in azure.writes()[writes:]], [('containerapp', 'hostname', 'delete')])
        self.assertIn(move.OLD_ENV, azure.environments)
        self.assertIn('genesis-old-tools', azure.apps)

    def test_a_bank_that_stops_answering_after_banking_avis_exchange_is_taken_off_stops_the_removal_there(self):
        answers = iter([{'status': 'ok', 'release': 'b' * 40}])
        class Once(Ready):
            def read(self, size=-1):
                return json.dumps(next(answers, {'status': 'starting'})).encode()
        azure = self.after_the_move()
        writes = len(azure.writes())
        with patch.object(move, 'WAIT', 0):
            text = self.run_move('remove-old', azure, expect_exit=True, opener=Once)
        self.assertIn('FAILED: bank.avispay.online did not answer.', text)
        self.assertEqual([call[:3] for call in azure.writes()[writes:]], [('containerapp', 'hostname', 'delete')])
        self.assertIn(move.OLD_ENV, azure.environments)

    def test_a_certificate_of_banking_avis_exchange_another_domain_holds_is_kept(self):
        azure = self.after_the_move()
        azure.apps['genesis-mifos-uat']['properties']['configuration']['ingress']['customDomains'] = [
            {'name': 'mifos.example.test', 'bindingType': 'SniEnabled', 'certificateId': ENVS + move.NEW_ENV + '/managedCertificates/banking'}]
        text = self.run_move('remove-old', azure)
        self.assertIn('Kept: the certificate banking, which a domain still holds.', text)
        self.assertIn(ENVS + move.NEW_ENV + '/managedCertificates/banking', azure.certificates)
        self.assertNotIn(move.OLD_ENV, azure.environments)

    # The bank owner: "Fix Mifos first, then remove the old one".
    def mifos_on_the_old_addresses(self, azure):
        """Mifos as the move left it: its link to Fineract and its own address on the old environment (deploy-uat.sh)."""
        old = move.OLD_ENV + '-example.italynorth.azurecontainerapps.io'
        azure.apps[move.MIFOS]['properties']['template']['containers'][0]['env'] = [
            {'name': 'FINERACT_UPSTREAM', 'value': 'http://genesis-fineract-uat.internal.' + old},
            {'name': 'FINERACT_API_URLS', 'value': 'https://genesis-mifos-uat.' + old},
            {'name': 'FINERACT_API_URL', 'value': 'https://genesis-mifos-uat.' + old}, {'name': 'TZ', 'value': 'UTC'}]
        return azure

    def test_repoint_old_points_mifos_to_the_new_environment_and_then_the_old_one_can_go(self):
        azure = self.mifos_on_the_old_addresses(self.after_the_move())
        new = move.NEW_ENV + '-example.italynorth.azurecontainerapps.io'
        # Each line is in the output and in the run's summary.
        self.assertEqual(self.run_move('survey-old', azure).count('STOP: still connected - app genesis-mifos-uat: its setting FINERACT_'), 3 * 2)
        mifos, others = copy.deepcopy(azure.apps[move.MIFOS]), {name: copy.deepcopy(item) for name, item in azure.apps.items() if name != move.MIFOS}
        writes = len(azure.writes())
        text = self.run_move('repoint-old', azure)
        pointed = [('FINERACT_UPSTREAM', 'http://genesis-fineract-uat.internal.' + new), ('FINERACT_API_URLS', 'https://genesis-mifos-uat.' + new),
                   ('FINERACT_API_URL', 'https://genesis-mifos-uat.' + new)]
        self.assertEqual(azure.writes()[writes:], [('containerapp', 'update', '-g', move.RG, '-n', move.MIFOS, '--container-name', move.MIFOS,
                                                    '--set-env-vars', *[key + '=' + value for key, value in pointed])])
        # Only those three settings changed, and no other app.
        mifos['properties']['template']['containers'][0]['env'] = [{'name': 'TZ', 'value': 'UTC'}] + [{'name': key, 'value': value} for key, value in pointed]
        self.assertEqual(azure.apps[move.MIFOS], mifos)
        self.assertEqual({name: item for name, item in azure.apps.items() if name != move.MIFOS}, others)
        for key, _ in pointed:
            self.assertIn("Pointed: genesis-mifos-uat's setting " + key + ' to the new environment.', text)
        self.assertIn('Mifos reaches Fineract in the new environment (UP).', text)
        self.assertIn('bank.avispay.online answers (release ' + 'b' * 40 + ').', text)
        # Nothing names the old environment any more: a second run changes nothing, and the old one can go.
        writes = len(azure.writes())
        self.assertIn('Nothing of the new system names the old environment.', self.run_move('repoint-old', azure))
        self.assertEqual(azure.writes()[writes:], [])
        self.assertNotIn('STOP', self.run_move('survey-old', azure))
        self.run_move('remove-old', azure)
        self.assertNotIn(move.OLD_ENV, azure.environments)
        self.assertEqual(azure.apps[move.MIFOS], mifos)

    def test_repoint_old_changes_nothing_while_a_setting_can_not_be_pointed(self):
        old = move.OLD_ENV + '-example.italynorth.azurecontainerapps.io'
        def mifos(name, value):
            return lambda azure: azure.apps[move.MIFOS]['properties']['template']['containers'][0]['env'].append({'name': name, 'value': value})
        def job(azure):
            azure.jobs['genesis-fineract-migrate']['properties']['template']['containers'][0]['env'] = [
                {'name': 'FINERACT_URL', 'value': 'http://genesis-fineract-uat.internal.' + old}]
        cases = {'app genesis-mifos-uat: its setting OLD_TOOLS_URL would name genesis-old-tools, which the new environment does not have.':
                 mifos('OLD_TOOLS_URL', 'https://genesis-old-tools.' + old),
                 'app genesis-mifos-uat: its setting OLD_ADDRESS names the old incoming address, which the new environment has no counterpart of.':
                 mifos('OLD_ADDRESS', 'http://203.0.113.9/'),
                 'job genesis-fineract-migrate: its setting FINERACT_URL is in a job, which is not changed here.': job}
        for problem, change in cases.items():
            with self.subTest(problem=problem[:50]):
                azure = self.mifos_on_the_old_addresses(self.after_the_move())
                change(azure)
                writes = len(azure.writes())
                text = self.run_move('repoint-old', azure, expect_exit=True)
                self.assertIn('STOP: ' + problem, text)
                self.assertIn('FAILED: Stopped before any change.', text)
                self.assertEqual(azure.writes()[writes:], [])

    def test_a_mifos_that_lets_only_its_allowed_addresses_in_is_said_to_be_so_and_one_not_up_stops(self):
        class Allowed(Ready):
            def __init__(self, url, timeout=None):
                if url.endswith(move.MIFOS_HEALTH):
                    raise move.urllib.error.HTTPError(url, 403, 'Forbidden', {}, None)
                super().__init__(url, timeout)
        text = self.run_move('repoint-old', self.mifos_on_the_old_addresses(self.after_the_move()), opener=Allowed)
        self.assertIn('Mifos lets only its allowed addresses in: its new revision runs; Fineract was not asked through it from here.', text)
        class Down(Ready):
            def read(self, size=-1):
                return json.dumps({'status': 'DOWN'} if self.url.endswith(move.MIFOS_HEALTH) else {'status': 'ok', 'release': 'b' * 40}).encode()
        with patch.object(move, 'WAIT', 0):
            text = self.run_move('repoint-old', self.mifos_on_the_old_addresses(self.after_the_move()), expect_exit=True, opener=Down)
        self.assertIn('FAILED: Fineract did not answer UP through Mifos.', text)

    def test_an_azure_error_shows_its_codes_never_the_command_or_the_answer(self):
        error = move.AzureError(('containerapp', 'secret', 'set', '-g', 'rg', '--secrets', 'name=example-stripe-key-value'),
                                'ERROR: (InvalidParameterValue) The value example-stripe-key-value is not valid.\nCode: InvalidParameterValue\n'
                                '{"error": {"code": "BadRequest", "message": "example-stripe-key-value"}}')
        self.assertEqual(str(error), 'Azure containerapp secret set failed: InvalidParameterValue, BadRequest')
        self.assertNotIn('example-stripe-key-value', str(error))
        self.assertEqual(str(move.AzureError(('rest',), 'no code here')), 'Azure rest failed: AZURE_CLI_ERROR')

    def test_the_newest_stable_api_is_used(self):
        with patch.object(move, 'az', FakeAzure()):
            self.assertEqual(move.versions(), {'containerApps': '2026-07-01', 'jobs': '2026-07-01', 'managedEnvironments': '2026-07-01'})


if __name__ == '__main__':
    unittest.main()
