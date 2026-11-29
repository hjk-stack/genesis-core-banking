import base64
import contextlib
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('eth_node', Path(__file__).with_name('eth-node.py'))
node = importlib.util.module_from_spec(spec)
spec.loader.exec_module(node)

# Requested by the bank owner: "We are not going with any provider at all", "Only for read and validate", "Checkpoint,
# go ahead build". The node's machine as the owner made it in the Azure portal - made up here - and the job run on it.
SUB = '00000000-0000-4000-8000-000000000001'
GROUP = '/subscriptions/' + SUB + '/resourceGroups/' + node.RG
NETWORK = GROUP + '/providers/Microsoft.Network/'
SCALE_SET_ID = GROUP + '/providers/Microsoft.Compute/virtualMachineScaleSets/' + node.SCALE_SET
VM = 'genesis-eth-node_0a1b2c3d'
NIC = NETWORK + 'networkInterfaces/vnet-italynorth-nic01-example'
NODE_VNET = NETWORK + 'virtualNetworks/vnet-italynorth'
SUBNET = NODE_VNET + '/subnets/snet-italynorth-1'
BANK_VNET = NETWORK + 'virtualNetworks/' + node.BANK_VNET
NSG = NETWORK + 'networkSecurityGroups/basicNsgvnet-italynorth-nic01'
SSH = {'name': 'SSH', 'direction': 'Inbound', 'access': 'Allow', 'priority': 300, 'protocol': 'Tcp',
       'sourceAddressPrefix': '*', 'destinationPortRange': '22'}
OUTBOUND = {'name': 'example-outbound', 'direction': 'Outbound', 'access': 'Deny', 'priority': 200, 'protocol': '*',
            'sourceAddressPrefix': '*', 'destinationPortRange': '25'}
SYNCING = {'geth': 'active', 'lighthouse': 'active', 'block': 0, 'peers': 7, 'syncing': True, 'current': 100,
           'highest': 23000000, 'cl_syncing': True, 'cl_distance': 5000, 'cl_peers': 40,
           'disk_size': 1024 * 2 ** 30, 'disk_free': 1000 * 2 ** 30}
INSTALLED = {'geth': '1.17.10', 'lighthouse': 'v8.3.3', 'lighthouse_sha256': 'ab' * 32, 'data_gib': 1007}
WRITES = ('create', 'update', 'delete', 'attach', 'invoke')


def answer(result=None, said=()):
    text = 'Enable succeeded: \n[stdout]\n' + ''.join(line + '\n' for line in said)
    if result is not None:
        text += node.RESULT + json.dumps(result) + '\n'
    return {'value': [{'code': 'ProvisioningState/succeeded', 'message': text + '[stderr]\n'}]}


def peered(name, remote):
    return {'name': name, 'remoteVirtualNetwork': {'id': remote}, 'peeringState': 'Connected'}


class FakeAzure:
    """Azure as the job finds it: reads answered from the made-up machine, every call kept."""

    def __init__(self, members=1, disk=True, running=True, node_prefix='172.16.0.0/24', rules=(SSH, OUTBOUND), joined=False,
                 mode='Flexible', installed=INSTALLED, status=SYNCING, install_said=()):
        self.members, self.disk, self.running, self.node_prefix, self.mode = members, disk, running, node_prefix, mode
        self.rules = [dict(rule) for rule in rules]
        self.joined, self.installed, self.status, self.install_said = joined, installed, status, install_said
        self.calls, self.scripts = [], []

    def vnet(self, own, name, prefix, subnets, peering_name, remote):
        return {'id': own, 'name': name, 'addressSpace': {'addressPrefixes': [prefix]}, 'subnets': subnets,
                'virtualNetworkPeerings': [peered(peering_name, remote)] if self.joined else []}

    def __call__(self, *args):
        self.calls.append(args)
        if args[:2] == ('vmss', 'show'):
            return {'id': SCALE_SET_ID, 'name': node.SCALE_SET, 'orchestrationMode': self.mode}
        if args[:2] == ('vm', 'list'):
            return ([{'name': VM + str(index or ''), 'virtualMachineScaleSet': {'id': SCALE_SET_ID}} for index in range(self.members)]
                    + [{'name': 'another-machine', 'virtualMachineScaleSet': None}])
        if args[:2] == ('vm', 'show'):
            disks = [{'lun': 1, 'name': 'genesis-eth-node_data', 'diskSizeGb': 1024,
                      'managedDisk': {'storageAccountType': 'PremiumV2_LRS'}}] if self.disk else []
            if self.disk == 2:
                disks.insert(0, {'lun': 0, 'name': 'genesis-eth-node_first', 'diskSizeGb': 1024,
                                 'managedDisk': {'storageAccountType': 'Premium_LRS'}})
            return {'name': VM, 'location': 'italynorth', 'zones': ['1'], 'hardwareProfile': {'vmSize': 'Standard_E2s_v6'},
                    'powerState': 'VM running' if self.running else 'VM deallocated', 'storageProfile': {'dataDisks': disks},
                    'networkProfile': {'networkInterfaces': [{'id': NIC}]}}
        if args[:3] == ('network', 'nic', 'show'):
            return {'id': NIC, 'networkSecurityGroup': {'id': NSG},
                    'ipConfigurations': [{'subnet': {'id': SUBNET}, 'privateIPAddress': '172.16.0.4'}]}
        if args[:3] == ('network', 'vnet', 'show'):
            if '--ids' in args:
                return self.vnet(NODE_VNET, 'vnet-italynorth', self.node_prefix, [{'id': SUBNET, 'name': 'snet-italynorth-1',
                                                                                  'addressPrefix': self.node_prefix}],
                                 node.TO_BANK, BANK_VNET)
            return self.vnet(BANK_VNET, node.BANK_VNET, '10.60.0.0/16', [{'id': BANK_VNET + '/subnets/container-apps',
                                                                         'name': 'container-apps', 'addressPrefix': '10.60.0.0/23'}],
                             node.FROM_BANK, NODE_VNET)
        if args[:3] == ('network', 'nsg', 'show'):
            return {'id': NSG, 'name': 'basicNsgvnet-italynorth-nic01', 'securityRules': self.rules}
        if args[:4] == ('network', 'vnet', 'peering', 'show'):
            return {'peeringState': 'Connected'}
        if args[:3] == ('vm', 'run-command', 'invoke'):
            with open(args[args.index('--scripts') + 1][1:]) as handle:
                script = handle.read()
            self.scripts.append(script)
            if 'systemctl restart' in script:
                return answer(self.installed, self.install_said)
            return answer(self.status)
        if args[-1] in WRITES or any(word in WRITES for word in args[:5]):
            return {}
        raise AssertionError('unexpected Azure call ' + repr(args))

    def writes(self):
        return [call for call in self.calls if any(word in WRITES for word in call[:5])]

    def value(self, call, flag):
        return call[call.index(flag) + 1]


def run(fake, mode):
    out = io.StringIO()
    with patch.object(node, 'az', fake), patch.object(node.time, 'sleep'), contextlib.redirect_stdout(out):
        node.main(mode)
    return out.getvalue()


def fingerprint(armored):
    """The v4 fingerprint of an armored OpenPGP public key: SHA-1 over its first packet, the public key itself."""
    lines = armored.strip().splitlines()
    body = lines[lines.index('') + 1:-1] if '' in lines else lines[1:-1]
    data = base64.b64decode(''.join(line for line in body if not line.startswith('=')))
    first = data[0]
    if first & 0x40:
        tag, size = first & 0x3F, data[1]
        if size < 192:
            start, length = 2, size
        elif size < 224:
            start, length = 3, ((size - 192) << 8) + data[2] + 192
        else:
            start, length = 6, int.from_bytes(data[2:6], 'big')
    else:
        tag, kind = (first >> 2) & 0x0F, first & 0x03
        width = {0: 1, 1: 2, 2: 4}[kind]
        start, length = 1 + width, int.from_bytes(data[1:1 + width], 'big')
    packet = data[start:start + length]
    assert tag == 6 and packet[0] == 4, 'not a version 4 public key'
    return hashlib.sha1(b'\x99' + len(packet).to_bytes(2, 'big') + packet).hexdigest().upper()


class EthNodeTests(unittest.TestCase):
    def test_plan_reads_and_reports_and_changes_nothing(self):
        fake = FakeAzure()
        out = run(fake, 'plan')
        self.assertEqual(fake.writes(), [])
        self.assertIn('Machine: ' + VM + ', Standard_E2s_v6, zone 1, VM running.', out)
        self.assertIn('Data disk: 1024 GiB on LUN 1, kept.', out)
        self.assertIn("apply opens it to the bank's apps (10.60.0.0/23) alone and closes all else.", out)
        self.assertIn('Inbound rules apply takes out: SSH (22 from *).', out)
        self.assertIn('Networks: node 172.16.0.0/24, bank 10.60.0.0/16 - apply connects them.', out)
        self.assertIn('Geth 1.17.10, Lighthouse v8.3.3 (checkpoint start)', out)
        self.assertIn('none - apply adds 1024 GiB Premium SSD v2 with 3750 IOPS.', run(FakeAzure(disk=False), 'plan'))
        self.assertIn('Data disk: 1024 GiB on LUN 0; 1024 GiB on LUN 1 - one too many: apply stops until one is removed.',
                      run(FakeAzure(disk=2), 'plan'))

    def test_apply_lets_only_the_bank_ask_connects_the_networks_then_installs_and_says_how_far_the_node_is(self):
        fake = FakeAzure()
        out = run(fake, 'apply')
        writes = fake.writes()
        self.assertEqual([call[:4] for call in writes], [
            ('network', 'nsg', 'rule', 'delete'), ('network', 'nsg', 'rule', 'create'), ('network', 'nsg', 'rule', 'create'),
            ('network', 'nsg', 'rule', 'create'), ('network', 'vnet', 'peering', 'create'), ('network', 'vnet', 'peering', 'create'),
            ('vm', 'run-command', 'invoke', '-g'), ('vm', 'run-command', 'invoke', '-g')])
        self.assertEqual(fake.value(writes[0], '-n'), 'SSH')
        flags = ('-n', '--priority', '--direction', '--access', '--protocol', '--source-address-prefixes',
                 '--destination-address-prefixes', '--destination-port-ranges')
        self.assertEqual([[fake.value(call, flag) for flag in flags] for call in writes[1:4]], [
            ['bank-rpc-only', '100', 'Inbound', 'Allow', 'Tcp', '10.60.0.0/23', '*', '8545'],
            ['no-other-inbound', '4096', 'Inbound', 'Deny', '*', '*', '*', '*'],
            ['no-way-into-bank', '100', 'Outbound', 'Deny', '*', '*', '10.60.0.0/16', '*']])
        self.assertNotIn('example-outbound', [fake.value(call, '-n') for call in writes[:4]])
        self.assertEqual([(fake.value(call, '--vnet-name'), fake.value(call, '-n'), fake.value(call, '--remote-vnet'),
                           fake.value(call, '--allow-vnet-access')) for call in writes[4:6]],
                         [('vnet-italynorth', 'eth-node-to-bank', BANK_VNET, 'true'),
                          (node.BANK_VNET, 'bank-to-eth-node', NODE_VNET, 'true')])
        self.assertTrue(all(fake.value(call, '-n') == VM and fake.value(call, '--command-id') == 'RunShellScript'
                            for call in writes[6:]))
        self.assertIn('Installed: Geth 1.17.10, Lighthouse v8.3.3 (archive SHA-256 ' + 'ab' * 32 + '); data disk 1007 GiB.', out)
        self.assertIn('Geth: syncing, block 100 of 23,000,000, 7 peers.', out)
        self.assertIn('Lighthouse: syncing, 5,000 slots behind, 40 peers.', out)
        self.assertIn('Disk: 24 GiB used of 1024 GiB.', out)

    def test_apply_adds_the_data_disk_in_the_machine_s_zone_before_anything_else(self):
        fake = FakeAzure(disk=False)
        run(fake, 'apply')
        create, attach = fake.writes()[:2]
        self.assertEqual(create[:2], ('disk', 'create'))
        self.assertEqual([fake.value(create, flag) for flag in ('-n', '--location', '--zone', '--sku', '--size-gb',
                                                                 '--disk-iops-read-write', '--disk-mbps-read-write')],
                         ['genesis-eth-node-data', 'italynorth', '1', 'PremiumV2_LRS', '1024', '3750', '125'])
        self.assertEqual(attach[:3], ('vm', 'disk', 'attach'))
        self.assertEqual([fake.value(attach, flag) for flag in ('--vm-name', '--name', '--lun', '--caching')],
                         [VM, 'genesis-eth-node-data', '0', 'None'])

    def test_a_second_run_changes_no_rule_and_no_network_and_installs_again(self):
        bank_only = {'name': 'bank-rpc-only', 'direction': 'Inbound', 'access': 'Allow', 'priority': 100, 'protocol': 'Tcp',
                     'sourceAddressPrefix': '10.60.0.0/23', 'destinationAddressPrefix': '*', 'destinationPortRange': '8545'}
        closed = {'name': 'no-other-inbound', 'direction': 'Inbound', 'access': 'Deny', 'priority': 4096, 'protocol': '*',
                  'sourceAddressPrefix': '*', 'destinationAddressPrefix': '*', 'destinationPortRange': '*'}
        into_bank = {'name': 'no-way-into-bank', 'direction': 'Outbound', 'access': 'Deny', 'priority': 100, 'protocol': '*',
                     'sourceAddressPrefix': '*', 'destinationAddressPrefixes': ['10.60.0.0/16'], 'destinationPortRange': '*'}
        fake = FakeAzure(rules=(bank_only, closed, into_bank, OUTBOUND), joined=True)
        out = run(fake, 'apply')
        self.assertEqual([call[:3] for call in fake.writes()], [('vm', 'run-command', 'invoke')] * 2)
        self.assertIn("only from the bank's apps (10.60.0.0/23), as wanted.", out)
        self.assertIn('- connected.', out)
        changed = FakeAzure(rules=(dict(bank_only, sourceAddressPrefix='*'), closed, into_bank), joined=True)
        run(changed, 'apply')
        update = changed.writes()[0]
        self.assertEqual((update[:4], changed.value(update, '-n'), changed.value(update, '--source-address-prefixes')),
                         (('network', 'nsg', 'rule', 'update'), 'bank-rpc-only', '10.60.0.0/23'))

    def test_what_the_job_will_not_do_blind_stops_it_before_any_change(self):
        for fake, words in ((FakeAzure(node_prefix='10.60.4.0/24'), 'overlap'), (FakeAzure(members=2), 'exactly one machine'),
                            (FakeAzure(members=0), 'exactly one machine'), (FakeAzure(running=False), 'not running'),
                            (FakeAzure(mode='Uniform'), 'not a Flexible one'), (FakeAzure(disk=2), '2 data disks of 900 GiB')):
            with self.subTest(words=words):
                with self.assertRaises(node.Refused) as stopped:
                    run(fake, 'apply')
                self.assertIn(words, str(stopped.exception))
                self.assertEqual(fake.writes(), [])
        with self.assertRaises(node.Refused):
            run(FakeAzure(), 'remove')

    def test_status_reads_only_and_says_it_in_plain_words(self):
        fake = FakeAzure()
        out = run(fake, 'status')
        self.assertEqual([call[:3] for call in fake.writes()], [('vm', 'run-command', 'invoke')])
        self.assertNotIn('systemctl restart', fake.scripts[0])
        self.assertNotIn('mkfs', fake.scripts[0])
        self.assertIn('Geth: syncing, block 100 of 23,000,000, 7 peers.', out)
        synced = dict(SYNCING, syncing=False, block=23456789, cl_syncing=False, cl_distance=0)
        self.assertEqual(node.report(synced)[:2], ['Geth: caught up at block 23,456,789, 7 peers.', 'Lighthouse: caught up, 40 peers.'])
        self.assertEqual(node.report(dict(SYNCING, syncing=False, block=0))[0], 'Geth: waiting for Lighthouse to lead it to the chain, 7 peers.')
        self.assertEqual(node.report(dict(SYNCING, geth='failed', peers=None))[0], 'Geth: not running (failed), - peers.')
        with self.assertRaises(node.Refused):
            run(FakeAzure(running=False), 'status')

    def test_the_install_checks_each_program_before_anything_of_it_runs_and_holds_no_key(self):
        script = node.install_script()
        lines = script.splitlines()

        def at(text):
            return next(index for index, line in enumerate(lines) if text in line)
        self.assertIn("curl -fsSL --retry 3 -o geth.tar.gz '" + node.GETH_URL + "'", script)
        self.assertLess(at("echo '" + node.GETH['sha256'] + "  geth.tar.gz' | sha256sum -c"), at('tar -xzf geth.tar.gz'))
        self.assertLess(at('tar -xzf geth.tar.gz'), at('/usr/local/bin/geth version'))
        self.assertLess(at('--verify lighthouse.tar.gz.asc lighthouse.tar.gz'), at('tar -xzf lighthouse.tar.gz'))
        self.assertIn("[ \"$signer\" = '15E66D941F697E28F49381F426416DC3F30674B0' ]", script)
        self.assertIn(node.LIGHTHOUSE_URL + '.asc', script)
        self.assertIn(Path(node.SIGP_KEY).read_text().strip(), script)
        geth = next(line for line in lines if line.startswith('ExecStart=/usr/local/bin/geth '))
        self.assertIn('--http.api eth,net,web3 ', geth)
        self.assertIn('--history.chain postmerge', geth)
        self.assertIn('--authrpc.addr 127.0.0.1', geth)
        for interface in ('admin', 'debug', 'personal', 'miner', 'txpool', '--ws', 'unlock', 'keystore', 'allow-insecure'):
            self.assertNotIn(interface, geth)
        lighthouse = next(line for line in lines if line.startswith('ExecStart=/usr/local/bin/lighthouse '))
        self.assertIn('--checkpoint-sync-url https://mainnet.checkpoint.sigp.io ', lighthouse)
        self.assertIn('--http-address 127.0.0.1', lighthouse)
        self.assertNotIn('validator', lighthouse)
        self.assertLess(at('if ! blkid -L "$LABEL"'), at('mkfs.ext4'))
        self.assertTrue(all(not ('jwt' in line and ('echo' in line or 'cat ' in line)) for line in lines))
        self.assertIn('(umask 077; openssl rand -hex 32 > /data/jwt.hex)', script)
        for text in (script, node.status_script()):
            checked = subprocess.run(['bash', '-n'], input=text, capture_output=True, text=True)
            self.assertEqual(checked.returncode, 0, checked.stderr)

    def test_the_lighthouse_key_is_sigma_prime_s_public_key_alone(self):
        key = Path(node.SIGP_KEY).read_text()
        self.assertTrue(key.startswith('-----BEGIN PGP PUBLIC KEY BLOCK-----'))
        self.assertNotIn('PRIVATE', key)
        self.assertEqual(fingerprint(key), node.LIGHTHOUSE['signer'])

    def test_a_machine_that_does_not_finish_shows_only_the_lines_the_script_marks(self):
        fake = FakeAzure(installed=None, install_said=('node: the data disk has partitions', 'example-unmarked-output'))
        with self.assertRaises(node.Refused) as stopped:
            run(fake, 'apply')
        self.assertEqual(str(stopped.exception), 'The machine did not finish: node: the data disk has partitions.')

    def test_an_azure_error_shows_its_codes_never_the_command_or_the_answer(self):
        error = node.AzureError(('vm', 'run-command', 'invoke', '-g', 'rg', '--scripts', '@example-script-path'),
                                'ERROR: (OperationNotAllowed) example-answer-text\nCode: OperationNotAllowed\n'
                                '{"error": {"code": "Conflict", "message": "example-answer-text"}}')
        self.assertEqual(str(error), 'Azure vm run-command invoke failed: OperationNotAllowed, Conflict')
        self.assertNotIn('example', str(error))
        self.assertEqual(str(node.AzureError(('vmss',), 'no code here')), 'Azure vmss failed: AZURE_CLI_ERROR')


if __name__ == '__main__':
    unittest.main()
