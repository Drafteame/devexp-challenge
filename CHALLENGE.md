# Challenge: horizontal WebSocket broadcast

## Context

We run a small broadcast WebSocket service in Node.js (`legacy/`). Backends POST a message to `/publish` and every connected client receives it. That works on one process and breaks as soon as we run two: each replica only knows its own sockets, so a message published to replica A never reaches clients connected to replica B.

Your job is to replace it with a service that runs in containers, scales horizontally, and still delivers every published message to every connected client, whichever replica holds the client and whichever replica receives the publish.

### See it break (2 minutes, Node.js 22+)

```sh
cd legacy && npm install && cd ..
PORT=8081 NODE_ID=replica-a node legacy/server.js &
PORT=8082 NODE_ID=replica-b node legacy/server.js &

node tools/broadcast-check.mjs \
  --ws ws://localhost:8081/ws --ws ws://localhost:8082/ws \
  --publish http://localhost:8081/publish \
  --min-nodes 2
# replica-a  delivered 100%   replica-b  delivered 0%   -> FAIL
```

## The contract you must keep

Existing clients and publishers will not change, so the new service must be a drop-in replacement on the wire.

| Endpoint | Request | Response |
| --- | --- | --- |
| `GET /ws` | WebSocket upgrade | First frame `{"type":"welcome","node":"<replica id>","ts":"<ISO-8601>"}`, then each broadcast as `{"type":"message","id":"<uuid>","ts":"<ISO-8601>","data":<any JSON>}`. Frames sent by the client are ignored. |
| `POST /publish` | `Authorization: Bearer <token>`, body `{"data": <any JSON>}`, max 64 KiB | `202 {"id":"<uuid>","recipients":<n>}`. Errors: `400` (`invalid_json`, `missing_data`), `401`, `413`. |
| `GET /healthz` | none | `200 {"status":"ok","node":"<replica id>","connections":<n>}` |

One point is left open on purpose. In the legacy service, `recipients` is the number of local sockets the message was written to. With many replicas that number is not known when the publish returns. Decide what it means in your service, or whether it goes away, and document the consequence for existing publishers.

## Your mission

1. Build the new broadcast service in **Clojure, Elixir, Scala or Rust**.
2. Run it locally as **at least 2 replicas behind a load balancer**, plus whatever infrastructure your design needs, with Docker Compose.
3. Prove cross-replica delivery with `tools/broadcast-check.mjs` (`--min-nodes 2` or more).
4. Design it for production: how it runs at our scale, how it fails, and how you would roll it out to replace the Node service.

### Production assumptions

Challenge them if you think they are wrong.

- Peak of 200,000 concurrent connections (big match nights).
- 2 publishes per second normally; bursts of up to 10 per second for about a minute around goals and final whistles.
- Payload of 2 KiB on average, 64 KiB maximum.
- p99 publish-to-client latency under 1 second.
- Several deploys per day, none of which may cause a visible outage.
- Runs on AWS. You choose the compute (EKS, ECS or other) and say why.

## Hard constraints

1. **Language.** Clojure, Elixir, Scala or Rust. Prefer one you have not used professionally, and tell us your prior experience either way. Explain the pros and cons of your choice *for this problem*, and what you would pick if the list were open.
2. **Docker.** Every service you build has a Dockerfile. The stack runs with Docker Compose, with at least 2 replicas of your service behind a load balancer of your choice. Killing one replica must not stop broadcasts to clients on the others.
3. **devenv.** `devenv shell` on a clean machine (Nix and Docker installed, nothing else) provides everything: language toolchain, build tool, formatter, linter, `pkl`, Node.js 22+ for the checker, and git hooks that run at least the formatter and linter on commit. Expose these devenv scripts, which we will run exactly as named:
    - `render-config`: evaluates the PKL modules and writes every generated config file.
    - `stack-up`: builds the images and starts the stack.
    - `stack-check`: runs `broadcast-check` against the running stack, across at least 2 replicas.
    - `stack-down`: stops the stack.
4. **PKL.** PKL is the single source of truth for configuration: ports, hostnames, replica count, backplane addresses, timeouts, limits and the wiring between containers. No such value is written by hand in two places. Anything else that needs it (Compose file, load balancer config, env files, app config) is generated from PKL or reads it. We expect a typed schema with constraints and at least two environments (for example `local` and `production`) that amend a shared base. Secrets such as the publish token never live in PKL files. How the app consumes its config (a language binding, rendered JSON or env, something else) is your call; justify it.

## Deliverables

A git repository (a link, or a zip that includes `.git`) containing:

1. Source code, Dockerfiles, PKL modules and your devenv files (`devenv.nix`, `devenv.yaml`, lock file). Whether generated files are committed is your call; explain it.
2. `docs/ARCHITECTURE.md`, starting from the template provided. It covers at least three ways to solve cross-replica broadcast and why you picked yours, diagrams, delivery semantics, failure modes, a capacity estimate for the production assumptions, how to operate it, the migration from the Node service, and your language choice.
3. `ai-log/`: full, unedited exports of every AI conversation or agent session you used (chat exports, agent transcripts, JSONL, Markdown: any format), plus `ai-log/README.md` filled in from the template.
4. A commit history that shows how you worked. We read it.

## Timebox, AI and rules

- **Timebox.** You have the weekend; we suggest about 10 hours of work. When you reach your limit, stop coding and write down what is missing and how you would finish it. An honest gap list scores better than a rushed feature.
- **AI is expected.** Use any assistant or agent you like. We look at how you learn tools you have never used, how you check what the AI tells you, and when you overrule it. Do not clean up the logs: dead ends are useful to us. Remove only secrets and personal data.
- **Reasoning over completeness.** A clear design with a partial implementation beats a complete implementation with no reasoning behind it.
- **Questions are welcome.** Email us; asking never counts against you.

### Stretch goals (optional, pick one or two at most)

- Catch-up of missed messages when a client reconnects.
- Graceful drain on SIGTERM that avoids a reconnect storm.
- A slow-consumer policy, with a test that shows it working.
- Prometheus metrics and a load-test result.
- Kubernetes manifests (for example for kind) generated from PKL.
- Container images built with Nix.

## Submission and live defense

Send the repository by the deadline in your invitation email. We then meet for 60 minutes:

| Time | What happens |
| --- | --- |
| 10 min | Live demo from a fresh clone: `devenv shell`, `render-config`, `stack-up`, `stack-check`. We will ask you to kill a replica mid-run. |
| 25 min | Deep dive into your architecture document. |
| 15 min | You walk us through your AI log. |
| 10 min | We give you a change request and design it with you, live. |
