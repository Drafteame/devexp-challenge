# Architecture: horizontal WebSocket broadcast

> Template. Keep the headings, replace the prompts. Short and specific beats long.
> Diagrams can be Mermaid, ASCII or images in `docs/`.

## 1. Summary

Three to five sentences: the design in one paragraph and the main trade-off you accepted.

## 2. Goals and non-goals

What this design guarantees, and what it explicitly does not try to do.

## 3. Options considered

At least three ways to deliver a publish to clients on every replica. For each: how it works, what it costs to run, how it fails, and why you kept or rejected it.

| Option | How it works | Pros | Cons | Verdict |
| --- | --- | --- | --- | --- |
| | | | | |

## 4. Chosen design

- Component diagram (clients, load balancer, replicas, anything else).
- Sequence of a publish, from `POST /publish` to the frame on a client connected to another replica.
- What each replica holds in memory and what lives elsewhere.

## 5. Contract and delivery semantics

- At-most-once, at-least-once or something else? Per client, per replica?
- Ordering: what can and cannot be reordered.
- What happens to messages published while a client is disconnected.
- What `recipients` means in your service, and the consequence for existing publishers.

## 6. Failure modes

For each: what the user sees, what the system does, how you detect it.

| Failure | User impact | System behaviour | Detection |
| --- | --- | --- | --- |
| A replica dies | | | |
| The backplane (if any) is down or slow | | | |
| A slow or stuck client | | | |
| A deploy (rolling restart) | | | |
| A network partition between replicas | | | |
| A publish burst well above the assumptions | | | |

## 7. Capacity estimate

Back-of-envelope for the production assumptions: connections per replica, memory per connection, frames and bytes per second out of each replica and in total, backplane throughput, number of replicas, rough cost. Show the arithmetic.

## 8. Operating it

Metrics, alerts, the autoscaling signal, dashboards you would want on day one, runbook entries for the top two incidents.

## 9. Security

Publish authentication, client authentication or origin checks, TLS termination, rate limits, secrets handling.

## 10. Migration from the Node service

How you would move live traffic from the legacy service to this one without breaking clients or publishers. Include rollback.

## 11. Language and tooling choices

- Language chosen, your prior experience with it, and its pros and cons *for this problem*.
- What you would choose if the list were open, and why.
- Load balancer, backplane, PKL consumption strategy, devenv setup: one line each on why.

## 12. What I would do next

The honest gap list: what is missing, what is fragile, what you would build in the next week.
