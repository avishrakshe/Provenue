/** Checks that a plain HBAR CryptoTransfer can credit a contract account (how x402 HBAR payments arrive). */
import { AccountId, Client, ContractId, Hbar, PrivateKey, TransferTransaction } from '@hiero-ledger/sdk'
import { loadEnv } from './env'

loadEnv()
const contract = process.argv[2] ?? '0.0.11739100'
const key = PrivateKey.fromStringECDSA((process.env.FUNDER_PRIVATE_KEY as string).slice(2))
const from = '0.0.11726613'
const client = Client.forTestnet().setOperator(AccountId.fromString(from), key)
try {
  const resp = await new TransferTransaction()
    .addHbarTransfer(AccountId.fromString(from), new Hbar(-0.1))
    .addHbarTransfer(AccountId.fromString(ContractId.fromString(contract).toString()), new Hbar(0.1))
    .execute(client)
  const r = await resp.getReceipt(client)
  console.log(`0.1 HBAR -> contract ${contract}: ${r.status}  https://hashscan.io/testnet/transaction/${resp.transactionId}`)
} catch (e) {
  console.log(`FAILED: ${(e as Error).message.split('\n')[0]}`)
}
client.close()
