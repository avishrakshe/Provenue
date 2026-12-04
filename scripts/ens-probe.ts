/** Keyless probe of ENSv2 on Sepolia: name availability, commitment ages, payment tokens, price. */
import { ENS_SEPOLIA_V2 } from '@provenue/ens'
import { ETHRegistrarAbi } from '@provenue/ens/abi/ETHRegistrar'
import { StandardRentPriceOracleAbi } from '@provenue/ens/abi/StandardRentPriceOracle'
import { createPublicClient, http, parseAbi } from 'viem'
import { sepolia } from 'viem/chains'

const label = process.argv[2] ?? 'provenue'
const c = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com') })
const reg = ENS_SEPOLIA_V2.ETHRegistrar
const oracle = ENS_SEPOLIA_V2.StandardRentPriceOracle
const read = (fn: string, args: unknown[] = [], abi: unknown = ETHRegistrarAbi, address: `0x${string}` = reg) =>
  c.readContract({ address, abi: abi as never, functionName: fn as never, args: args as never }).catch((e: Error) => `ERR ${e.message.split('\n')[0]}`)

console.log('available', label, await read('isAvailable', [label]))
for (const k of ['MIN_COMMITMENT_AGE', 'MAX_COMMITMENT_AGE', 'MIN_REGISTER_DURATION', 'BENEFICIARY', 'rentPriceOracle']) console.log(k, await read(k))
for (const [n, t] of [['MockUSDC', ENS_SEPOLIA_V2.MockUSDC], ['MockDAI', ENS_SEPOLIA_V2.MockDAI]] as const) {
  console.log(n, t, 'isPaymentToken', await read('isPaymentToken', [t], StandardRentPriceOracleAbi, oracle))
  console.log('  price 1y', await read('getRegisterPrice', [label, 31_536_000n, t], StandardRentPriceOracleAbi, oracle))
  console.log('  decimals', await read('decimals', [], parseAbi(['function decimals() view returns (uint8)']), t))
}
const mock = parseAbi(['function mint(address,uint256)', 'function faucet()', 'function owner() view returns (address)'])
console.log('MockUSDC owner()', await read('owner', [], mock, ENS_SEPOLIA_V2.MockUSDC))
