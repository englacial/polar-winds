#!/usr/bin/env bash
# Stage 2: single-task Batch job (build cubes + vortex indices).
set -euo pipefail
IMAGE="${1:?usage: submit_stage2.sh IMAGE_URI}"
REGION=$(python3 -c "import yaml;print(yaml.safe_load(open('config/params.yaml'))['region'])")
gcloud batch jobs submit "psc-stage2-$(date +%s)" --location "$REGION" --config - <<JSON
{
  "taskGroups": [{"taskSpec": {
    "runnables": [{"container": {"imageUri": "${IMAGE}", "commands": ["psc.build_cube"]}}],
    "computeResource": {"cpuMilli": 16000, "memoryMib": 122880},
    "maxRetryCount": 6
  }}],
  "allocationPolicy": {
    "instances": [{"policy": {"machineType": "n2-highmem-16", "provisioningModel": "SPOT"}}],
    "location": {"allowedLocations": ["regions/${REGION}"]}
  },
  "logsPolicy": {"destination": "CLOUD_LOGGING"}
}
JSON
