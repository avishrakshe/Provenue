import type { NextConfig } from 'next'

const config: NextConfig = {
  transpilePackages: ['@provenue/analysis', '@provenue/ens', '@provenue/hedera', '@provenue/ledger', '@provenue/policy'],
  serverExternalPackages: ['@hiero-ledger/sdk'],
}

export default config
