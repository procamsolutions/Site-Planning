// Makes the licensing server's secrets. Run once per environment:
//   npm run keys:generate            → writes .env.local (git-ignored) for local development
//   npm run keys:generate -- --print → prints them to paste into the host's environment settings
// Never commit the output. The PUBLIC key it prints goes into both apps (see the setup guide).
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const env = {
  LICENSE_SIGNING_KEY: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
  LICENSE_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  IP_HASH_SALT: randomBytes(24).toString('base64url'),
};
const publicRaw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
const text = Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';

if (process.argv.includes('--print')) {
  process.stdout.write(text);
} else {
  if (existsSync('.env.local')) {
    console.error('.env.local already exists; not overwriting it (its keys may already be in the apps).');
    process.exit(1);
  }
  writeFileSync('.env.local', `${text}SITE_URL=http://localhost:5173\n`, { mode: 0o600 });
  console.log('Wrote .env.local (git-ignored).');
}
console.error(`\nPublic key for the apps (safe to share):\n${publicRaw}\n`);
