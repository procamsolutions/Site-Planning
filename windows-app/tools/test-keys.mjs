// For the Windows build machine: a throwaway licensing key pair, printed as KEY=value lines for
// $GITHUB_ENV. The installer built next trusts its public key and the local test server, so the
// installed-app tests can unlock it. Never used for a release (that key comes from a secret).
import { generateKeyPairSync } from 'node:crypto'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const port = 5455
console.log(`AUVREN_TEST_SIGNING_KEY=${privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')}`)
console.log(`AUVREN_TEST_SERVER_PORT=${port}`)
console.log(`MAIN_VITE_LICENSE_PUBLIC_KEY=${publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')}`)
console.log(`MAIN_VITE_LICENSE_SERVER=http://localhost:${port}`)
