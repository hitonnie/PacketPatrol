import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import builder from 'electron-builder';

const { Arch, Platform, build } = builder;
const { build: settings } = JSON.parse(readFileSync('package.json', 'utf8'));
const output = resolve('release/signed');
const windows = process.platform === 'win32';

if (!windows && process.platform !== 'darwin') {
  throw new Error('Use Windows or macOS to build a publisher-signed release for your platform.');
}

function requireWindowsSignature(file) {
  execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    '$signature = Get-AuthenticodeSignature -LiteralPath $env:PACKET_PATROL_VERIFY_FILE;' +
    ' if ($signature.Status -ne "Valid" -or !$signature.TimeStamperCertificate) {' +
    ' throw "A valid, timestamped Authenticode signature is required: $($signature.Status)" };' +
    ' Write-Host "Verified Authenticode publisher: $($signature.SignerCertificate.Subject)"',
  ], {
    env: { ...process.env, PACKET_PATROL_VERIFY_FILE: file },
    stdio: 'inherit',
  });
}

let targets;
let verifiedMacApps = 0;
const config = {
  ...settings,
  directories: { ...settings.directories, output },
  forceCodeSigning: true,
};

if (windows) {
  const signer = process.env.PACKET_PATROL_WINDOWS_SIGNER;
  if (!signer && !process.env.WIN_CSC_LINK && !process.env.CSC_LINK) {
    throw new Error('Configure a trusted Windows signing certificate with PACKET_PATROL_WINDOWS_SIGNER or WIN_CSC_LINK.');
  }
  config.win = {
    ...settings.win,
    signtoolOptions: {
      ...settings.win.signtoolOptions,
      ...(signer && { certificateSubjectName: signer }),
      signingHashAlgorithms: ['sha256'],
    },
  };
  targets = Platform.WINDOWS.createTarget('nsis', Arch.x64);
} else {
  const apiKey = ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'];
  const appleId = ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'];
  if (![apiKey, appleId].some((credentials) => credentials.every((name) => process.env[name]))) {
    throw new Error('Configure Apple notarization credentials before building a Mac release.');
  }
  // Override the package default explicitly because electron-builder merges both configurations.
  config.mac = { ...settings.mac, identity: '', type: 'distribution', notarize: true, hardenedRuntime: true };
  config.afterSign = async (context) => {
    const product = context.packager.appInfo.productFilename;
    const app = join(context.appOutDir, product + '.app');
    execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
    execFileSync('xcrun', ['stapler', 'validate', app], { stdio: 'inherit' });
    execFileSync('spctl', ['--assess', '--type', 'execute', '--verbose=2', app], { stdio: 'inherit' });
    verifiedMacApps++;
  };
  targets = Platform.MAC.createTarget('dmg', Arch.arm64, Arch.x64);
}

const artifacts = await build({ config, targets, publish: 'never' });

if (windows) {
  const installer = artifacts.find((file) => /^Packet-Patrol-Setup-.+\.exe$/i.test(basename(file)));
  if (!installer) throw new Error('The signed Windows installer was not produced.');
  requireWindowsSignature(join(output, 'win-unpacked', 'PacketPatrol.exe'));
  requireWindowsSignature(installer);
} else {
  const images = artifacts.filter((file) => file.endsWith('.dmg'));
  if (images.length !== 2 || verifiedMacApps !== 2) throw new Error('Both notarized Mac editions are required.');
  for (const image of images) execFileSync('hdiutil', ['verify', image], { stdio: 'inherit' });
}

console.log('Verified desktop packages in ' + output);
