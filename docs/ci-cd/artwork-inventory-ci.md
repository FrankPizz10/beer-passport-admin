# Artwork inventory CI addition (delivery note)

Workflow files cannot be pushed by the agent GitHub App (403 on tree
creation, see the delivery note at the top of `.github/workflows/ci.yml`).
Frank or Codex: apply this by adding the step below to the `server` job in
`.github/workflows/ci.yml`, after the "Viewer secret synchronization
checks" step. Changes under `scripts/` already classify as backend in
`scripts/classify-ci-changes.cjs`, so no classifier change is needed.
Once applied, this docs copy can be deleted.

```yaml
      - name: Artwork inventory scanner checks
        working-directory: .
        run: |
          python3 -m py_compile scripts/artwork-inventory/artwork_inventory.py
          PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/artwork-inventory/tests
```

Lint is not part of the existing server job for Python scripts; the
scanner and its tests are kept ruff-clean locally (ruff 0.17.1, matching
the hub pin) and can join a lint step if one is added later.
