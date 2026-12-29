---
id: ADR-0003
title: "Exclude Stateful Reverse Tunnels From Bunny Edge Scripting"
status: accepted
type: architecture
created: 2026-12-12
updated: 2026-12-29
authors:
  - { name: "zimme", role: human }
approvers:
  - { name: "zimme", role: human }
supersedes: []
superseded-by: ""
---

# ADR-0003: Exclude Stateful Reverse Tunnels From Bunny Edge Scripting

## Summary

Exclude stateful reverse tunnels and WebSocket rendezvous brokers from
`bunny-edge-scripts`, keeping this repository focused on stateless Bunny Edge
Scripts such as `@zimme/bunny-ddns`. Record the hosted routing evidence and the
platform capabilities required before revisiting the approach.

## Context

A reverse-tunnel connector opens an outbound WebSocket connection to a single
Edge Script isolate or instance. An independent viewer's HTTP request must reach
that exact process to forward traffic over the live socket.

Bunny Edge Scripting hostnames address a deployment rather than an individual
instance. Running before cache changes when code executes, and sticky sessions
keep one client on an origin, but neither primitive binds two independent
clients (connector and viewer) to the same live process.

## Decision Drivers

- Deterministic routing to the live socket owner across concurrent traffic,
  reconnects, and restarts.
- Avoiding dropped requests, elevated latency, and duplicate or ambiguous writes
  under relay retries.
- Keeping `bunny-edge-scripts` focused on stateless, Edge-Scripting-native
  workloads with a minimal security surface.

## Decision

Do not build or ship stateful reverse-tunnel or WebSocket rendezvous Edge
Scripts in this repository. Keep the retired `experiments/http-ws-tunnel` probe
removed. Direct reverse-tunnel workloads to a dedicated single-host runtime such
as [Carrothole](https://github.com/zimme/carrothole).

## Hosted Evidence

The local probe exchanged fixed messages inside one instance. Separate temporary
hosted tests used a single Bunny Edge Script deployment with execution before
cache enabled. The owner opened six authenticated reverse WebSocket links to its
own hostname so other isolates could attempt to relay messages across those
links. A request counted as successful only when a unique 32-byte echo matched
the expected owner and connector session.

With one connector and one client network, each strategy received 130 sequential
requests including link rotation and 20 requests after a forced restart:

| Strategy                                   | Successful echoes |
| ------------------------------------------ | ----------------: |
| Local lookup only                          |            10/130 |
| One peer lookup                            |            62/130 |
| Local lookup and up to three peer attempts |            95/130 |

The final strategy produced 14 consecutive HTTP 503 responses over roughly 39
seconds and succeeded on 50 of 78 requests sent in groups of six.

A second test used two connector sessions and replaced two of six links every 15
seconds across 48 bursts of six requests per strategy (288 requests total):

- Allowing one outstanding request per link succeeded `192/288` times.
- Multiplexing improved success to `248/288` (`86.1%`), with 39 HTTP 503
  responses, one client DNS error, and five consecutive completely failed
  bursts.

Evidence limits: these samples cover one client network and small 32-byte
echoes. They do not establish global success rates, HTTP streaming throughput,
public WebSocket forwarding reliability, or operating cost. Additional retries
increase latency and traffic and risk duplicating writes after uncertain
dispatch.

## Consequences

- `bunny-edge-scripts` releases, reviews, and security audits stay focused on
  stateless Edge Scripts such as `@zimme/bunny-ddns`.
- Users requiring NAT traversal or outbound reverse tunnels must run a separate
  host-based runtime rather than an Edge Script in this repository.
- Future agents and maintainers have an explicit record explaining why the probe
  was retired and what must change before trying again.

## Alternatives Considered

- **Peer-relay WebSocket mesh across Edge Script isolates**: Missed requests
  clustered even with active connectors, and retry amplification risks duplicate
  writes.
- **External shared session registry without owner-directed routing**: A
  registry can identify which isolate owns a connector session, but cannot route
  an independent viewer request to that specific isolate.

## When To Reconsider

Revisit this decision only if Bunny Edge Scripting (or a native platform
primitive such as durable stateful objects/actors or instance-addressed routing)
provides deterministic routing to a specific live session owner. Before shipping
or scaling beyond one instance, demonstrate correct session selection across
regions, concurrent traffic, link rotation, disconnects, and restarts, with
fail-closed offline handling and no duplicate dispatch.

## References

- [Architecture Decisions](README.md)
- [Carrothole](https://github.com/zimme/carrothole)
