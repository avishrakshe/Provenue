import { attestOnce } from './attest-run'

console.log(JSON.stringify(await attestOnce(), null, 2))
