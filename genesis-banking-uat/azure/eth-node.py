#!/usr/bin/env python3
"""GENESIS's own Ethereum node, for reading and checking only.

Requested by the bank owner: "We are not going with any provider at all", "the question is to activate a NODE ...
Only for read and validate", and for its start "Checkpoint, go ahead build". The owner made the machine in the Azure
portal: the scale set genesis-eth-node in the bank's resource group (one Ubuntu 24.04 machine in Italy North, zone 1,
with a network of its own). This job prepares that machine through Azure's run command - nobody logs in to it:

  plan    reads the machine, its disk and both networks and says what apply would do; changes nothing.
  apply   adds the 1 TiB data disk where the machine has none; lets only the bank's apps reach the node's query port
          and nothing else in, and the node itself into the bank's network not at all; connects the node's network
          with the bank's; gives the node its own address, a name known in the bank's network alone; installs Geth
          and Lighthouse at fixed versions, checked before they run, and starts them. Run again, it changes only what
          differs.
  status  asks the node how far it is: caught up or still syncing, its block, its peers and its free disk.
  prune   removes the chain's history before the Merge with Geth's own command, measured before and after.

The node holds no key and no wallet: it reads the chain and checks every block itself. The secret Geth and Lighthouse
share (their JWT) is made on the machine and never leaves it.
"""
import ipaddress
import json
import os
import re
import subprocess
import sys
import tempfile
import time

RG = 'genesis-banking-rg'
SCALE_SET = 'genesis-eth-node'
# The bank's apps (move-uat-network.py's network) are the only ones that may ask the node.
BANK_VNET, BANK_SUBNET = 'genesis-banking-uat-vnet', 'container-apps'
RPC_PORT = 8545
# The owner: "Let's start small and scaling" - 1 TiB first, then, with the disk full: "You expand to 2" (TiB). Apply grows
# the disk the machine has while it runs; it never makes one smaller.
DISK = {'name': SCALE_SET + '-data', 'sku': 'PremiumV2_LRS', 'gb': 2048, 'iops': 3750, 'mbps': 125}
MIN_DISK_GB = 900
RPC_RULE, CLOSED_RULE, BANK_CLOSED_RULE = 'bank-rpc-only', 'no-other-inbound', 'no-way-into-bank'
TO_BANK, FROM_BANK = 'eth-node-to-bank', 'bank-to-eth-node'
# The owner: "The address must be a dedicated URL". The node's own name, in a private zone that only the bank's network
# reads (no public name, no public DNS): the bank asks NODE_URL, and the name follows the machine's address.
ZONE, HOST, ZONE_LINK = 'genesis.internal', 'eth-node', 'bank-network'
NODE_NAME = HOST + '.' + ZONE
NODE_URL = 'http://' + NODE_NAME + ':' + str(RPC_PORT)
# Fixed versions, checked on the machine before anything of them runs: Geth by its archive's SHA-256 (taken from the
# archive whose signature by Geth's Linux builder key FDE5A1A044FA13D2F7ADA019A61A13569BA28146 was checked when it was
# pinned); Lighthouse by its signature, which must be Sigma Prime's release key (sigp-release-key.asc, the key
# Lighthouse's release notes name).
GETH = {'version': '1.17.10', 'archive': 'geth-linux-amd64-1.17.10-1df30b18.tar.gz',
        'sha256': 'e016aca8cc391c8d5d14dc17c9af589488d99c37ed71d892213c80757935ba64'}
GETH_URL = 'https://gethstore.blob.core.windows.net/builds/' + GETH['archive']
LIGHTHOUSE = {'version': 'v8.3.3', 'archive': 'lighthouse-v8.3.3-x86_64-unknown-linux-gnu.tar.gz',
              'signer': '15E66D941F697E28F49381F426416DC3F30674B0'}
LIGHTHOUSE_URL = 'https://github.com/sigp/lighthouse/releases/download/' + LIGHTHOUSE['version'] + '/' + LIGHTHOUSE['archive']
SIGP_KEY = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'sigp-release-key.asc')
# The owner chose the checkpoint start: Lighthouse takes a recent finalized state once, from its own team's server,
# and checks every block from there itself.
CHECKPOINT = 'https://mainnet.checkpoint.sigp.io'
RESULT = 'NODE-RESULT '
WAIT = 180


class AzureError(RuntimeError):
    """An Azure call failed: its error codes only - a command line or Azure's raw answer can carry more than it should."""

    def __init__(self, args, stderr):
        codes = []
        for match in re.findall(r'"code"\s*:\s*"([A-Za-z][A-Za-z0-9]{2,63})"|^\(([A-Za-z][A-Za-z0-9]{2,63})\)'
                                r'|^\s*Code:\s*([A-Za-z][A-Za-z0-9]{2,63})\s*$', stderr or '', re.MULTILINE):
            code = next(item for item in match if item)
            if code not in codes:
                codes.append(code)
        self.codes = codes[:3] or ['AZURE_CLI_ERROR']
        words = [arg for arg in args[:4] if re.fullmatch(r'[a-z][a-z-]*', arg)]
        super().__init__('Azure ' + ' '.join(words) + ' failed: ' + ', '.join(self.codes))


class Refused(RuntimeError):
    """Something on Azure the job won't change blind: nothing is changed."""


def az(*args):
    result = subprocess.run(['az', *args, '--only-show-errors', '-o', 'json'], capture_output=True, text=True)
    if result.returncode:
        raise AzureError(args, result.stderr)
    return json.loads(result.stdout) if result.stdout.strip() else None


def name_of(resource_id):
    return resource_id.rstrip('/').split('/')[-1]


def group_of(resource_id):
    return resource_id.split('/resourceGroups/')[1].split('/')[0]


def prefixes(vnet):
    return [ipaddress.ip_network(prefix) for prefix in (vnet.get('addressSpace') or {}).get('addressPrefixes') or []]


def state():
    """What is on Azure now: the scale set's one machine, its disks and network, and the bank's network."""
    scale_set = az('vmss', 'show', '-g', RG, '-n', SCALE_SET)
    if (scale_set or {}).get('orchestrationMode') != 'Flexible':
        raise Refused('The scale set ' + SCALE_SET + ' is not a Flexible one.')
    members = [vm for vm in az('vm', 'list', '-g', RG) or []
               if ((vm.get('virtualMachineScaleSet') or {}).get('id') or '').lower()
               .endswith('/virtualmachinescalesets/' + SCALE_SET)]
    if len(members) != 1:
        raise Refused('The scale set must hold exactly one machine; it holds ' + str(len(members)) + '.')
    vm = az('vm', 'show', '-d', '-g', RG, '-n', members[0]['name'])
    # Azure can leave an attached disk's size out of the machine's own description: after the first apply attached the
    # node's Premium SSD v2 disk, plan still said "none", and apply would have made it again. Its size is read from the
    # disk itself.
    for disk in vm['storageProfile'].get('dataDisks') or []:
        if not disk.get('diskSizeGb') and (disk.get('managedDisk') or {}).get('id'):
            disk['diskSizeGb'] = (az('disk', 'show', '--ids', disk['managedDisk']['id']) or {}).get('diskSizeGB')
    nic = az('network', 'nic', 'show', '--ids', vm['networkProfile']['networkInterfaces'][0]['id'])
    subnet_id = nic['ipConfigurations'][0]['subnet']['id']
    node_vnet = az('network', 'vnet', 'show', '--ids', subnet_id.split('/subnets/')[0])
    node_subnet = next((item for item in node_vnet.get('subnets') or [] if item['id'].lower() == subnet_id.lower()), {})
    bank_vnet = az('network', 'vnet', 'show', '-g', RG, '-n', BANK_VNET)
    bank_subnet = next((item for item in bank_vnet.get('subnets') or [] if item['name'] == BANK_SUBNET), None)
    if not bank_subnet:
        raise Refused('The bank network has no subnet ' + BANK_SUBNET + '.')
    nsg_id = (nic.get('networkSecurityGroup') or {}).get('id')
    if not nsg_id:
        raise Refused("The node's network interface has no network security group.")
    zone = next((item for item in az('network', 'private-dns', 'zone', 'list', '-g', RG) or [] if item.get('name') == ZONE), None)
    link = record = None
    if zone:
        link = next((item for item in az('network', 'private-dns', 'link', 'vnet', 'list', '-g', RG, '-z', ZONE) or []
                     if ((item.get('virtualNetwork') or {}).get('id') or '').lower() == bank_vnet['id'].lower()), None)
        record = next((item for item in az('network', 'private-dns', 'record-set', 'a', 'list', '-g', RG, '-z', ZONE) or []
                       if item.get('name') == HOST), None)
    return {'vm': vm, 'nic': nic, 'node_vnet': node_vnet, 'node_subnet': node_subnet, 'bank_vnet': bank_vnet,
            'bank_prefix': bank_subnet.get('addressPrefix') or (bank_subnet.get('addressPrefixes') or [None])[0],
            'nsg': az('network', 'nsg', 'show', '--ids', nsg_id), 'zone': zone, 'zone_link': link,
            'record': sorted(item.get('ipv4Address') for item in (record or {}).get('aRecords') or [])}


def node_ip(found):
    return found['nic']['ipConfigurations'][0].get('privateIPAddress')


def own_dns(found):
    """DNS servers the bank's network set for itself; with them its apps would never see the private zone."""
    return ((found['bank_vnet'].get('dhcpOptions') or {}).get('dnsServers')) or []


def named(found):
    return bool(found['zone'] and found['zone_link'] and found['record'] == [node_ip(found)])


def large_disks(vm):
    return [disk for disk in vm['storageProfile'].get('dataDisks') or [] if (disk.get('diskSizeGb') or 0) >= MIN_DISK_GB]


def data_disk(vm):
    return (large_disks(vm) or [None])[0]


def wanted_rules(bank_prefix, bank_network):
    """The node's only way in: its query port, from the bank's apps; everything else that would come in is closed. The
    node itself opens nothing into the bank's network (the bank's questions are answered on the bank's own connection)."""
    return {RPC_RULE: {'priority': 100, 'direction': 'Inbound', 'access': 'Allow', 'protocol': 'Tcp',
                       'source': [bank_prefix], 'destination': ['*'], 'ports': str(RPC_PORT)},
            CLOSED_RULE: {'priority': 4096, 'direction': 'Inbound', 'access': 'Deny', 'protocol': '*',
                          'source': ['*'], 'destination': ['*'], 'ports': '*'},
            BANK_CLOSED_RULE: {'priority': 100, 'direction': 'Outbound', 'access': 'Deny', 'protocol': '*',
                               'source': ['*'], 'destination': bank_network, 'ports': '*'}}


def addresses(rule, side):
    many = rule.get(side + 'AddressPrefixes') or []
    return sorted(many) if many else [rule.get(side + 'AddressPrefix')]


def same_rule(rule, wanted):
    return (str(rule.get('priority')) == str(wanted['priority']) and rule.get('direction') == wanted['direction']
            and rule.get('access') == wanted['access'] and rule.get('protocol') == wanted['protocol']
            and addresses(rule, 'source') == sorted(wanted['source']) and addresses(rule, 'destination') == sorted(wanted['destination'])
            and (rule.get('destinationPortRange') or ','.join(rule.get('destinationPortRanges') or [])) == wanted['ports'])


def rule_changes(nsg, bank_prefix, bank_network):
    """The inbound rules to take out (any other one that lets something in) and the node's own ones to set."""
    wanted = wanted_rules(bank_prefix, bank_network)
    rules = {rule['name']: rule for rule in nsg.get('securityRules') or []}
    remove = [rule for name, rule in rules.items()
              if name not in wanted and rule.get('direction') == 'Inbound' and rule.get('access') == 'Allow']
    put = {name: rule for name, rule in wanted.items() if name not in rules or not same_rule(rules[name], rule)}
    return remove, put, rules


def peering(vnet, name):
    return next((item for item in vnet.get('virtualNetworkPeerings') or [] if item['name'] == name), None)


def describe_rule(rule):
    return (rule['name'] + ' (' + (rule.get('destinationPortRange') or ','.join(rule.get('destinationPortRanges') or []) or '*')
            + ' from ' + (rule.get('sourceAddressPrefix') or ','.join(rule.get('sourceAddressPrefixes') or []) or '*') + ')')


def checks(found, connecting):
    """What apply and status refuse before they do anything."""
    node, bank = prefixes(found['node_vnet']), prefixes(found['bank_vnet'])
    if connecting and any(a.overlaps(b) for a in node for b in bank):
        raise Refused("The node's network and the bank's overlap; they can't be connected.")
    if connecting and own_dns(found):
        raise Refused("The bank's network uses DNS servers of its own; the node's name would not be found there.")
    if connecting and not node_ip(found):
        raise Refused("The node's network interface has no private address.")
    if found['vm'].get('powerState') != 'VM running':
        raise Refused('The machine is not running. Start it in Azure first.')
    # The machine formats its data disk once; with two of that size it could take the wrong one.
    if len(large_disks(found['vm'])) > 1:
        raise Refused('The machine has ' + str(len(large_disks(found['vm']))) + ' data disks of ' + str(MIN_DISK_GB)
                      + ' GiB or more; keep the one it should use and remove the other in Azure.')


def plan(found):
    vm, nsg = found['vm'], found['nsg']
    disks = large_disks(vm)
    remove, put, _ = rule_changes(nsg, found['bank_prefix'], bank_network(found))
    lines = ['Machine: ' + vm['name'] + ', ' + vm['hardwareProfile']['vmSize'] + ', zone ' + ','.join(vm.get('zones') or ['-'])
             + ', ' + (vm.get('powerState') or 'state unknown') + '.',
             'Data disk: ' + ('; '.join(str(disk['diskSizeGb']) + ' GiB on LUN ' + str(disk['lun']) for disk in disks)
                              + ((' - apply grows it to ' + str(DISK['gb']) + ' GiB.' if smaller(disks[0]) else ', kept.') if len(disks) == 1
                                 else ' - one too many: apply stops until one is removed.') if disks else
                              'none - apply adds ' + str(DISK['gb']) + ' GiB Premium SSD v2 with ' + str(DISK['iops']) + ' IOPS.'),
             'Query port ' + str(RPC_PORT) + ': ' + ('only from the bank\'s apps (' + found['bank_prefix'] + '), as wanted.' if not put
                                                     else 'apply opens it to the bank\'s apps (' + found['bank_prefix'] + ') alone and closes all else.')]
    if remove:
        lines.append('Inbound rules apply takes out: ' + '; '.join(describe_rule(rule) for rule in remove) + '.')
    if (found['node_subnet'].get('networkSecurityGroup') or {}).get('id'):
        lines.append("Note: the node's subnet has a security group of its own as well; apply leaves it as it is.")
    joined = peering(found['node_vnet'], TO_BANK) and peering(found['bank_vnet'], FROM_BANK)
    lines.append('Networks: node ' + ', '.join(map(str, prefixes(found['node_vnet']))) + ', bank '
                 + ', '.join(map(str, prefixes(found['bank_vnet']))) + (' - connected.' if joined else ' - apply connects them.'))
    lines.append('Node address: ' + NODE_URL + (" - the bank's network uses DNS servers of its own: apply stops." if own_dns(found)
                                                else " - set, in the bank's network alone." if named(found)
                                                else " - apply gives the node this name, known in the bank's network alone."))
    lines.append('Node software: Geth ' + GETH['version'] + ', Lighthouse ' + LIGHTHOUSE['version']
                 + ' (checkpoint start) - apply installs them, checked, and starts them.')
    return lines


def smaller(disk):
    return (disk.get('diskSizeGb') or 0) < DISK['gb']


def grow_disk(disk):
    """The data disk made larger while the machine runs; the machine grows its file system with it (INSTALL)."""
    disk_id = (disk.get('managedDisk') or {}).get('id')
    if not disk_id:
        raise Refused("The data disk's Azure name is not known; grow it in Azure.")
    az('disk', 'update', '--ids', disk_id, '--size-gb', str(DISK['gb']))


def add_disk(vm):
    """The data disk, in the machine's own zone, where the scale set gave it none."""
    # Never a second one: a disk of that name that the machine does not list is looked at in Azure first.
    if any(disk.get('name') == DISK['name'] for disk in az('disk', 'list', '-g', RG) or []):
        raise Refused('The disk ' + DISK['name'] + ' exists already, but the machine does not list it; check it in Azure.')
    zone = (vm.get('zones') or [None])[0]
    if not zone:
        raise Refused('The machine has no zone; a Premium SSD v2 disk needs one.')
    luns = [disk['lun'] for disk in vm['storageProfile'].get('dataDisks') or []]
    az('disk', 'create', '-g', RG, '-n', DISK['name'], '--location', vm['location'], '--zone', zone, '--sku', DISK['sku'],
       '--size-gb', str(DISK['gb']), '--disk-iops-read-write', str(DISK['iops']), '--disk-mbps-read-write', str(DISK['mbps']))
    az('vm', 'disk', 'attach', '-g', RG, '--vm-name', vm['name'], '--name', DISK['name'], '--lun', str(max(luns) + 1 if luns else 0),
       '--caching', 'None')


def bank_network(found):
    return [str(prefix) for prefix in prefixes(found['bank_vnet'])]


def set_rules(found):
    nsg = found['nsg']
    remove, put, rules = rule_changes(nsg, found['bank_prefix'], bank_network(found))
    group, name = group_of(nsg['id']), nsg['name']
    for rule in remove:
        az('network', 'nsg', 'rule', 'delete', '-g', group, '--nsg-name', name, '-n', rule['name'])
    for rule_name, rule in put.items():
        az('network', 'nsg', 'rule', 'update' if rule_name in rules else 'create', '-g', group, '--nsg-name', name,
           '-n', rule_name, '--priority', str(rule['priority']), '--direction', rule['direction'], '--access', rule['access'],
           '--protocol', rule['protocol'], '--source-address-prefixes', *rule['source'], '--source-port-ranges', '*',
           '--destination-address-prefixes', *rule['destination'], '--destination-port-ranges', rule['ports'])


def connect(found):
    """The node's network and the bank's, connected both ways; the security group decides what may pass."""
    for vnet, remote, peering_name in ((found['node_vnet'], found['bank_vnet'], TO_BANK),
                                       (found['bank_vnet'], found['node_vnet'], FROM_BANK)):
        if not peering(vnet, peering_name):
            az('network', 'vnet', 'peering', 'create', '-g', group_of(vnet['id']), '-n', peering_name, '--vnet-name', vnet['name'],
               '--remote-vnet', remote['id'], '--allow-vnet-access', 'true')
    deadline = time.time() + WAIT
    while True:
        states = [(az('network', 'vnet', 'peering', 'show', '-g', group_of(vnet['id']), '--vnet-name', vnet['name'], '-n', peering_name)
                   or {}).get('peeringState') for vnet, peering_name in ((found['node_vnet'], TO_BANK), (found['bank_vnet'], FROM_BANK))]
        if all(item == 'Connected' for item in states):
            return
        if time.time() > deadline:
            raise Refused('The networks did not connect in time: ' + ', '.join(str(item) for item in states) + '.')
        time.sleep(10)


def name_node(found):
    """The node's dedicated address: its name in the private zone, which is linked to the bank's network alone and
    follows the machine's private address."""
    ip = node_ip(found)
    if not found['zone']:
        az('network', 'private-dns', 'zone', 'create', '-g', RG, '-n', ZONE)
    if not found['zone_link']:
        az('network', 'private-dns', 'link', 'vnet', 'create', '-g', RG, '-z', ZONE, '-n', ZONE_LINK,
           '-v', found['bank_vnet']['id'], '-e', 'false')
    if ip not in found['record']:
        az('network', 'private-dns', 'record-set', 'a', 'add-record', '-g', RG, '-z', ZONE, '-n', HOST, '-a', ip)
    for old in found['record']:
        if old != ip:
            az('network', 'private-dns', 'record-set', 'a', 'remove-record', '-g', RG, '-z', ZONE, '-n', HOST, '-a', old,
               '--keep-empty-record-set')


def run_on(vm_name, script):
    """A script run on the node's machine through Azure's run command; its one result line, read back. Only lines
    the script itself marks ("node: ...") are ever shown from what it printed."""
    folder = tempfile.mkdtemp(prefix='eth-node-')
    file = os.path.join(folder, 'script.sh')
    try:
        with open(file, 'w') as handle:
            handle.write(script)
        answer = az('vm', 'run-command', 'invoke', '-g', RG, '-n', vm_name, '--command-id', 'RunShellScript',
                    '--scripts', '@' + file)
    finally:
        if os.path.exists(file):
            os.remove(file)
        os.rmdir(folder)
    message = '\n'.join(item.get('message') or '' for item in (answer or {}).get('value') or [])
    for line in reversed(message.splitlines()):
        if line.startswith(RESULT):
            return json.loads(line[len(RESULT):])
    said = [line for line in message.splitlines() if line.startswith('node: ')][-5:]
    raise Refused('The machine did not finish: ' + ('; '.join(said) or 'no answer') + '.')


def install_script():
    """Prepares the machine and starts the node: the data disk, the node's own user, the two programs (each checked
    before anything of it runs) and their services. Nothing it prints carries a secret."""
    with open(SIGP_KEY) as handle:
        key = handle.read().strip()
    if not key.startswith('-----BEGIN PGP PUBLIC KEY BLOCK-----') or 'PRIVATE' in key:
        raise Refused('sigp-release-key.asc must hold a public key only.')
    values = {'@@MIN_BYTES@@': str(MIN_DISK_GB * 2 ** 30), '@@GETH_URL@@': GETH_URL, '@@GETH_SHA256@@': GETH['sha256'],
              '@@GETH_VERSION@@': GETH['version'], '@@LIGHTHOUSE_URL@@': LIGHTHOUSE_URL,
              '@@LIGHTHOUSE_SIGNER@@': LIGHTHOUSE['signer'], '@@LIGHTHOUSE_VERSION@@': LIGHTHOUSE['version'],
              '@@CHECKPOINT@@': CHECKPOINT, '@@RPC_PORT@@': str(RPC_PORT), '@@NODE_NAME@@': NODE_NAME, '@@RESULT@@': RESULT,
              '@@SIGP_KEY@@': key}
    script = INSTALL
    for placeholder, value in values.items():
        script = script.replace(placeholder, value)
    return script


INSTALL = r'''#!/bin/bash
# GENESIS's Ethereum node, read and validate only (genesis-banking-uat/azure/eth-node.py).
set -euo pipefail
umask 022
fail() { echo "node: $*"; exit 3; }
# Never while Geth's history cut (prune) still runs: Geth must stay stopped until it ends.
if pgrep -f -- '/usr/local/bin/geth prune-history' >/dev/null; then fail "Geth's history cut is still running"; fi
LABEL=ethdata
# The data disk: the one empty disk of its size, formatted once under its label and never again.
if ! blkid -L "$LABEL" >/dev/null 2>&1; then
  mapfile -t disks < <(lsblk -dnbo NAME,SIZE,TYPE | awk -v min=@@MIN_BYTES@@ '$3 == "disk" && $2 >= min { print "/dev/" $1 }')
  [ "${#disks[@]}" -eq 1 ] || fail "expected one data disk, found ${#disks[@]}"
  disk=${disks[0]}
  [ "$(lsblk -nro NAME "$disk" | wc -l)" -eq 1 ] || fail "the data disk has partitions"
  [ -z "$(blkid -o value -s TYPE "$disk" 2>/dev/null || true)" ] || fail "the data disk already holds a file system"
  mkfs.ext4 -q -L "$LABEL" -m 0 "$disk"
fi
mkdir -p /data
grep -q "^LABEL=$LABEL " /etc/fstab || echo "LABEL=$LABEL /data ext4 defaults,noatime,nofail 0 2" >> /etc/fstab
mountpoint -q /data || mount /data
# A disk made larger in Azure: the machine reads its new size, and its file system grows with it while the node runs.
device=$(readlink -f "$(blkid -L "$LABEL")")
rescan="/sys/class/block/$(basename "$device")/device/rescan"
if [ -w "$rescan" ]; then echo 1 > "$rescan"; fi
resize2fs "$device" >/dev/null 2>&1 || true
id ethnode >/dev/null 2>&1 || useradd --system --home-dir /data --no-create-home --shell /usr/sbin/nologin ethnode
install -d -o ethnode -g ethnode -m 0750 /data/geth /data/lighthouse
# The secret Geth and Lighthouse share: made here once, readable by the node alone, never shown.
if [ ! -s /data/jwt.hex ]; then (umask 077; openssl rand -hex 32 > /data/jwt.hex); fi
chown ethnode:ethnode /data/jwt.hex
chmod 0400 /data/jwt.hex
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
# Geth: its archive must have the pinned SHA-256 before anything of it runs.
curl -fsSL --retry 3 -o geth.tar.gz '@@GETH_URL@@' || fail "Geth could not be downloaded"
echo '@@GETH_SHA256@@  geth.tar.gz' | sha256sum -c --quiet - || fail "the Geth archive does not match its pinned checksum"
tar -xzf geth.tar.gz
install -m 0755 geth-linux-amd64-*/geth /usr/local/bin/geth.new
mv -f /usr/local/bin/geth.new /usr/local/bin/geth
/usr/local/bin/geth version | grep -qx 'Version: @@GETH_VERSION@@-stable' || fail "Geth reports another version"
# Lighthouse: its archive must carry Sigma Prime's signature before anything of it runs.
curl -fsSL --retry 3 -o lighthouse.tar.gz '@@LIGHTHOUSE_URL@@' || fail "Lighthouse could not be downloaded"
curl -fsSL --retry 3 -o lighthouse.tar.gz.asc '@@LIGHTHOUSE_URL@@.asc' || fail "Lighthouse's signature could not be downloaded"
export GNUPGHOME="$work/gnupg"
install -d -m 0700 "$GNUPGHOME"
gpg --batch --quiet --import >/dev/null 2>&1 <<'KEY'
@@SIGP_KEY@@
KEY
signer=$(gpg --batch --status-fd 1 --verify lighthouse.tar.gz.asc lighthouse.tar.gz 2>/dev/null | awk '$2 == "VALIDSIG" { print $NF }' || true)
[ "$signer" = '@@LIGHTHOUSE_SIGNER@@' ] || fail "the Lighthouse archive is not signed by Sigma Prime's release key"
tar -xzf lighthouse.tar.gz lighthouse
install -m 0755 lighthouse /usr/local/bin/lighthouse.new
mv -f /usr/local/bin/lighthouse.new /usr/local/bin/lighthouse
/usr/local/bin/lighthouse --version | grep -q '^Lighthouse @@LIGHTHOUSE_VERSION@@-' || fail "Lighthouse reports another version"
lighthouse_sha256=$(sha256sum lighthouse.tar.gz | cut -d' ' -f1)
# Geth answers questions on its query port (the security group lets only the bank's apps reach it) with the read
# interfaces alone; no keys, no wallet. It keeps the chain from the Merge on (the owner's choice). It takes questions
# sent to its own name (the bank's) or to an address, as Geth does; any other name it refuses.
cat > /etc/systemd/system/geth.service <<'UNIT'
[Unit]
Description=Geth - GENESIS Ethereum node, read and validate only
Wants=network-online.target
After=network-online.target
RequiresMountsFor=/data

[Service]
User=ethnode
Group=ethnode
ExecStart=/usr/local/bin/geth --mainnet --datadir /data/geth --syncmode snap --history.chain postmerge --http --http.addr 0.0.0.0 --http.port @@RPC_PORT@@ --http.api eth,net,web3 --http.vhosts localhost,@@NODE_NAME@@ --authrpc.addr 127.0.0.1 --authrpc.port 8551 --authrpc.jwtsecret /data/jwt.hex --maxpeers 25 --nat none
Restart=always
RestartSec=5
TimeoutStopSec=300
LimitNOFILE=65536
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true

[Install]
WantedBy=multi-user.target
UNIT
# Lighthouse starts from the checkpoint once and checks every block from there; its own interface stays on the machine.
cat > /etc/systemd/system/lighthouse.service <<'UNIT'
[Unit]
Description=Lighthouse - GENESIS Ethereum node, read and validate only
Wants=network-online.target
After=network-online.target geth.service
RequiresMountsFor=/data

[Service]
User=ethnode
Group=ethnode
ExecStart=/usr/local/bin/lighthouse bn --network mainnet --datadir /data/lighthouse --execution-endpoint http://127.0.0.1:8551 --execution-jwt /data/jwt.hex --checkpoint-sync-url @@CHECKPOINT@@ --http --http-address 127.0.0.1 --http-port 5052 --target-peers 50 --disable-upnp
Restart=always
RestartSec=5
TimeoutStopSec=300
LimitNOFILE=65536
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --quiet geth lighthouse
systemctl restart geth lighthouse
sleep 5
systemctl is-active --quiet geth || fail "Geth did not start"
systemctl is-active --quiet lighthouse || fail "Lighthouse did not start"
size=$(df -B1G --output=size /data | tail -1 | tr -d ' ')
echo "@@RESULT@@{\"geth\":\"@@GETH_VERSION@@\",\"lighthouse\":\"@@LIGHTHOUSE_VERSION@@\",\"lighthouse_sha256\":\"$lighthouse_sha256\",\"data_gib\":$size}"
'''

STATUS = r'''#!/bin/bash
# GENESIS's Ethereum node: how far it is (genesis-banking-uat/azure/eth-node.py status). Reads only.
set -uo pipefail
rpc() { curl -s --max-time 5 -H 'Content-Type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":[]}" http://127.0.0.1:@@RPC_PORT@@ || true; }
beacon() { curl -s --max-time 5 "http://127.0.0.1:5052$1" || true; }
GETH_STATE=$(systemctl is-active geth 2>/dev/null || true) LIGHTHOUSE_STATE=$(systemctl is-active lighthouse 2>/dev/null || true) \
SYNCING=$(rpc eth_syncing) BLOCK=$(rpc eth_blockNumber) PEERS=$(rpc net_peerCount) \
CL_SYNC=$(beacon /eth/v1/node/syncing) CL_PEERS=$(beacon /eth/v1/node/peer_count) \
DISK=$(df -B1 --output=size,avail /data 2>/dev/null | tail -1 || true) python3 - <<'PY'
import json, os
def answer(name):
    try:
        return json.loads(os.environ.get(name) or 'null')
    except ValueError:
        return None
def number(value):
    try:
        return int(value, 16) if isinstance(value, str) and value.startswith('0x') else int(value)
    except (TypeError, ValueError):
        return None
syncing = (answer('SYNCING') or {}).get('result')
disk = (os.environ.get('DISK') or '').split()
cl_sync = (answer('CL_SYNC') or {}).get('data') or {}
print('@@RESULT@@' + json.dumps({
    'geth': os.environ.get('GETH_STATE') or 'unknown', 'lighthouse': os.environ.get('LIGHTHOUSE_STATE') or 'unknown',
    'block': number((answer('BLOCK') or {}).get('result')), 'peers': number((answer('PEERS') or {}).get('result')),
    'syncing': bool(syncing), 'current': number((syncing or {}).get('currentBlock')) if syncing else None,
    'highest': number((syncing or {}).get('highestBlock')) if syncing else None,
    'cl_syncing': cl_sync.get('is_syncing'), 'cl_distance': number(cl_sync.get('sync_distance')),
    'cl_peers': number(((answer('CL_PEERS') or {}).get('data') or {}).get('connected')),
    'disk_size': number(disk[0]) if len(disk) == 2 else None, 'disk_free': number(disk[1]) if len(disk) == 2 else None}))
PY
'''


def status_script():
    return STATUS.replace('@@RPC_PORT@@', str(RPC_PORT)).replace('@@RESULT@@', RESULT)


PRUNE = r'''#!/bin/bash
# GENESIS's Ethereum node: the chain's history before the Merge removed with Geth's own command (eth-node.py prune).
# The bank owner, of the full data disk: "No you delete all data before 2022". Geth cuts only at the Merge (15 September
# 2022); every block from there on stays. Each part is measured before and after, Geth is stopped for the cut and
# started again in any case, and nothing else on the disk is touched.
set -uo pipefail
DB=/data/geth/geth/chaindata
size() { if [ -e "$1" ]; then du -sxB1 "$1" 2>/dev/null | cut -f1; else echo 0; fi; }
measure() {
  echo "{\"geth\":$(size /data/geth),\"history\":$(size $DB/ancient/chain),\"state_history\":$(size $DB/ancient/state),\"lighthouse\":$(size /data/lighthouse),\"free\":$(df -B1 --output=avail /data | tail -1 | tr -d ' ')}"
}
mountpoint -q /data || { echo "node: the data disk is not mounted"; exit 3; }
[ -d "$DB" ] || { echo "node: Geth has no database"; exit 3; }
before=$(measure)
postmerge=$(grep -c -- '--history.chain postmerge' /etc/systemd/system/geth.service || true)
systemctl stop geth
if systemctl is-active --quiet geth; then echo "node: Geth did not stop"; exit 3; fi
out=$(mktemp)
# Geth's command names the history it keeps (its first run stopped with "--history.chain flag is required").
runuser -u ethnode -- /usr/local/bin/geth prune-history --history.chain postmerge --datadir /data/geth </dev/null >"$out" 2>&1
code=$?
said=$(tail -n 3 "$out" | tr -cd '[:print:]\n' | cut -c1-200 | python3 -c 'import json, sys; print(json.dumps(sys.stdin.read().splitlines()))')
rm -f "$out"
systemctl start geth
sleep 5
running=$(systemctl is-active geth 2>/dev/null || true)
after=$(measure)
echo "@@RESULT@@{\"before\":$before,\"after\":$after,\"postmerge\":${postmerge:-0},\"code\":$code,\"said\":$said,\"geth\":\"$running\"}"
'''


def prune_script():
    return PRUNE.replace('@@RESULT@@', RESULT)


def sizes(measured):
    def gib(name):
        return str(round((measured.get(name) or 0) / 2 ** 30))
    return ('Geth ' + gib('geth') + ' GiB (block history ' + gib('history') + ' GiB, state history ' + gib('state_history')
            + ' GiB), Lighthouse ' + gib('lighthouse') + ' GiB, free ' + gib('free') + ' GiB.')


def prune_report(result):
    """What the cut found, did and left, in plain words."""
    lines = ['Before: ' + sizes(result['before']),
             'Geth runs with ' + ('the chain from the Merge on.' if result.get('postmerge') else 'the whole chain history.')]
    freed = (result['before'].get('history') or 0) - (result['after'].get('history') or 0)
    if result.get('code') == 0 and freed >= 2 ** 30:
        lines.append("History before the Merge (15 September 2022) removed with Geth's own command: "
                     + str(round(freed / 2 ** 30)) + ' GiB.')
    elif result.get('code') == 0:
        lines.append('Geth found no history before the Merge to remove: it was never loaded.')
    else:
        lines.append("Geth's cut did not finish (exit " + str(result.get('code')) + '): ' + ('; '.join(result.get('said') or []) or 'no words') + '.')
    lines.append('After: ' + sizes(result['after']))
    if result.get('geth') != 'active':
        lines.append('Geth did not start again (' + str(result.get('geth')) + ').')
    return lines


def report(status):
    """The node's status in plain words."""
    gib = 2 ** 30
    # Only what the programs answered: a Geth without blocks yet is starting (it may be fetching block headers), and a
    # Lighthouse that gave no answer is not answering yet - never "caught up".
    if status.get('geth') != 'active':
        execution = 'not running (' + str(status.get('geth')) + ')'
    elif status.get('syncing'):
        execution = 'syncing, block ' + format(status.get('current') or 0, ',') + ' of ' + format(status.get('highest') or 0, ',')
    elif not status.get('block'):
        execution = 'starting, no blocks yet'
    else:
        execution = 'caught up at block ' + format(status['block'], ',')
    if status.get('lighthouse') != 'active':
        consensus = 'not running (' + str(status.get('lighthouse')) + ')'
    elif status.get('cl_syncing') is None:
        consensus = 'not answering yet'
    elif status.get('cl_syncing'):
        consensus = 'syncing, ' + format(status.get('cl_distance') or 0, ',') + ' slots behind'
    else:
        consensus = 'caught up'
    lines = ['Geth: ' + execution + ', ' + str(status.get('peers') if status.get('peers') is not None else '-') + ' peers.',
             'Lighthouse: ' + consensus + ', ' + str(status.get('cl_peers') if status.get('cl_peers') is not None else '-') + ' peers.']
    if status.get('disk_size'):
        used = status['disk_size'] - (status.get('disk_free') or 0)
        lines.append('Disk: ' + str(round(used / gib)) + ' GiB used of ' + str(round(status['disk_size'] / gib)) + ' GiB.')
    return lines


def main(mode):
    if mode not in ('plan', 'apply', 'status', 'prune'):
        raise Refused('Mode must be plan, apply, status or prune.')
    found = state()
    if mode == 'plan':
        for line in plan(found):
            print(line, flush=True)
        return
    checks(found, connecting=mode == 'apply')
    vm = found['vm']
    if mode == 'apply':
        for line in plan(found):
            print(line, flush=True)
        if not data_disk(vm):
            add_disk(vm)
            print('Data disk added.', flush=True)
        elif smaller(data_disk(vm)):
            grow_disk(data_disk(vm))
            print('Data disk grown to ' + str(DISK['gb']) + ' GiB.', flush=True)
        set_rules(found)
        print('Query port open to the bank\'s apps alone.', flush=True)
        connect(found)
        print('Networks connected.', flush=True)
        name_node(found)
        print('Node address: ' + NODE_URL + ", in the bank's network alone.", flush=True)
        installed = run_on(vm['name'], install_script())
        print('Installed: Geth ' + installed['geth'] + ', Lighthouse ' + installed['lighthouse'] + ' (archive SHA-256 '
              + installed['lighthouse_sha256'] + '); data disk ' + str(installed['data_gib']) + ' GiB.', flush=True)
    if mode == 'prune':
        for line in prune_report(run_on(vm['name'], prune_script())):
            print(line, flush=True)
    for line in report(run_on(vm['name'], status_script())):
        print(line, flush=True)


if __name__ == '__main__':
    try:
        main(sys.argv[1] if len(sys.argv) > 1 else 'plan')
    except (AzureError, Refused) as error:
        print('Stopped: ' + str(error), file=sys.stderr)
        sys.exit(1)
