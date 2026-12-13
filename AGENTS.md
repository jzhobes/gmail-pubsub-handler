# Project Agent Guidelines

## Coding Standards

- Use relative ESM imports with explicit file extensions.
- Write conditionals with braces and multiline bodies.
- Follow the existing Pub/Sub CloudEvent handler and `transactionRules` structure.
- Add Gmail automation by defining a rule with a `matches` predicate and an `execute` handler.
- Reuse existing service methods and helpers where appropriate.

## Validation

- Prefer targeted tests and lint checks.
- Avoid running integration tests against live services unless explicitly requested.
