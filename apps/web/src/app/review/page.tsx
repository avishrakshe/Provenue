export default function Review() {
  return (
    <>
      <h1>Review queue (Bloxchain Deed Vault)</h1>
      <p className="lead">
        Holdco never holds the master key. Its key holds a single custom role, <code>HOLDCO_REQUESTER</code>, which can only{' '}
        <em>sign a request</em> for allowlisted calls: <code>setText</code> on acquired names and governed Uniswap swaps. A person reviews the decoded
        request, and the broadcaster (a reviewer service operated by a human) executes it. Name transfers are not granted to holdco at all.
        Only the owner can move a name, through a time-locked Delayed release.
      </p>
      <div className="note">
        Signed requests are bearer instruments, so this public site never shows or links them. The queue runs next to the reviewer&apos;s
        broadcaster key (<code>pnpm tsx scripts/review-queue.ts</code>, localhost only). Each request can be exported as{' '}
        <code>.bloxmeta.json</code> and imported in the Bloxchain Platform under Approvals → Import signed file.
      </div>
      <h2>On-chain outcomes (Sepolia)</h2>
      <table>
        <tbody>
          <tr><td>Allowed: holdco requests <code>setText(agent-context)</code> → reviewer approves → executes</td><td><span className="pill ok">COMPLETED</span></td></tr>
          <tr><td>Rejected: holdco requests a name transfer to an unknown address</td><td><span className="pill bad">NoPermission</span></td></tr>
          <tr><td>Rejected: holdco targets a resolver that is not on the allowlist</td><td><span className="pill bad">TargetNotWhitelisted</span></td></tr>
          <tr><td>Delayed release: the owner time-locks a name transfer</td><td><span className="pill warn">PENDING</span></td></tr>
        </tbody>
      </table>
      <p className="muted">Transaction links for each outcome are listed in the README once deployed (see deployments/vault-sepolia.json).</p>
    </>
  )
}
