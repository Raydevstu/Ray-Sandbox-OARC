# Project-wise env vars for OpenCode + hindsight-memory (Ray) in this local runtime.
# Dot-source in PowerShell before starting OpenCode from this project:
#   . .\.opencode\set-hindsight-memory-env.ps1
#
# Discovered runtime DB defaults (docker postgres: hindsight-memory-slice-postgres-1 / db=hindsight):
#   tenant: sandbox-tenant
#   banks (examples): ray-dashboard-test, kafsh, glm-cortext-orcastrator, ...
#   project_ids seen in events: project-1, ray-dashboard-test

$env:RAY_MEMORY_AGENT_ID = "opencode"
$env:RAY_MEMORY_TENANT_ID = "sandbox-tenant"
$env:RAY_MEMORY_BANK_ID = "ray-dashboard-test"
$env:RAY_MEMORY_PROJECT_ID = "project-1"
$env:RAY_MEMORY_SCOPES = "memory:read memory:write events:write"
$env:RAY_MEMORY_IMPORT_ENDPOINT = "http://127.0.0.1:3018/api/project-memory/import"

Write-Host "Hindsight memory env set for project '$env:RAY_MEMORY_PROJECT_ID' (tenant=$env:RAY_MEMORY_TENANT_ID, bank=$env:RAY_MEMORY_BANK_ID). Start/restart OpenCode from this shell to pick up MCP headers."
