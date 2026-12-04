# Dealer checkout demo: mock Quantum Metric MCP

This is a stateless Streamable HTTP MCP endpoint with read-only tools. The process keeps up to 20 live and 20 rehearsal replay samples in separate buffers; re-arming a run does not clear live evidence. Revenue, conversion, and affected sessions are illustrative estimates; observed failure counts, error text, and request IDs come from the local demo backend. Replay steps are reconstructed, not a recording. Nothing calls a real Quantum Metric tenant.

## Connect the Teams responder

1. Deploy the branch through the repository's normal pipeline. The hidden frontend is `/6d7f6f98` and the dashboard is `/6d7f6f98/qm`.
2. In the Devin organization used by the Teams On-call responder, add a custom remote MCP server named **QM Demo** in the MCP settings. Select **Streamable HTTP** and enter `https://devindemos.com/api/6d7f6f98/qm/mcp` (substitute the deployed host when different). Enable the connector for that responder's investigation sessions, not just the presenter's personal sessions.
3. If the app host sets `QM_MCP_TOKEN_6D7F6F98`, configure the same value as an `Authorization: Bearer …` header in the connector's secret settings. Otherwise leave auth empty. The browser dashboard is a separate synthetic-data read endpoint and does not use this token.
4. Use `get_friction_ranking` to verify the connection, then call `get_friction_details` with `friction_id: QM-4821`. After a checkout failure, select a returned `session_id` for `get_session_replay`. Search the app logs for the matching request ID and service `6d7f6f98-api`.
5. Configure `AUTOMATIONS_TEAMS_WEBHOOK_URL` as for the Parts Desk. For live reporting, open `/6d7f6f98?reports=on`; when `SESSION_SECRET` is enabled, use the presenter's approved session link. Verify one alert lands in Teams and that the responder actually invokes the tools. The application intentionally does not create a second session after Teams delivery. Without a webhook, it uses the shared Slack fallback.

## Walk the checkout

1. **Cart:** Select a synthetic dealer, change a filter quantity or remove a line, and enter a demo PO. Leave dealer pricing selected for the failure path.
2. **Delivery:** Choose dealer pickup or ship to a demo address, and select a date. Pickup is free; shipping adds $15.95.
3. **Payment:** Choose the dealer account (Net 30) or the preset demo card. Retail uses the demo card. For shipments, uncheck “Billing same as shipping” to edit the billing address.
4. **Review & Place Order:** Check the choices and total, then select **Place Order**. Dealer pricing returns HTTP 500; retail returns a synthetic order number. Reset restores the sample cart and re-arms reporting when authorized.

The Teams Experience Alert shows estimated impact and observed checkout status. Its replay button and responder note point to the triggering session. The replay reconstructs the final submitted journey: dealer, changes to cart quantities, whether a PO was entered, delivery and payment methods, and the **Place Order** failure with the HTTP request ID. Raw PO numbers, addresses and card details are never sent to the checkout API.

The existing regression in `e2e/6d7f6f98-checkout.spec.js` walks both journeys. The dealer success assertion is marked as an expected failure while the seeded HTTP 500 is present, so the normal Playwright suite stays green. Remove that annotation in the fix PR and verify both paths confirm with the expected totals. Run without `reports=on` while developing the fix. Do not merge or deploy as part of the demo.
