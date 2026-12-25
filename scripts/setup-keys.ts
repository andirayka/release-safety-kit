// Creates a test key pair and certificate for update signing. Run once per checkout.
// The certificate goes into the APK at build time, so new keys need a new APK.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

if (existsSync('keys/private-key.pem') && existsSync('certs/certificate.pem')) {
  console.log('Keys already exist in keys/ and certs/.');
} else {
  execFileSync('npx', [
    'expo-updates', 'codesigning:generate',
    '--key-output-directory', 'keys',
    '--certificate-output-directory', 'certs',
    '--certificate-validity-duration-years', '10',
    '--certificate-common-name', 'release-safety-kit test key',
  ], { stdio: 'inherit' });
}
