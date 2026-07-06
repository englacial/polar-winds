#!/usr/bin/env bash
# Pre-Stage-1 container rehearsal: run the one-week preview build (extract +
# cube + viz + manifest, all under era5-polar/preview) as a single Cloud Batch
# task. Exercises the image, entrypoint, Batch submission, and IAM end to end
# for pennies. Usage: ./batch/submit_rehearsal.sh <IMAGE_URI>
set -euo pipefail
IMAGE="${1:?usage: submit_rehearsal.sh IMAGE_URI}"
REGION=$(python3 -c "import yaml;print(yaml.safe_load(open('config/params.yaml'))['region'])")
gcloud batch jobs submit "psc-rehearsal-$(date +%s)" --location "$REGION" --config - <<JSON
{
  "taskGroups": [{"taskSpec": {
    "runnables": [{"container": {"imageUri": "${IMAGE}", "commands": ["tools.preview_build"]}}],
    "computeResource": {"cpuMilli": 8000, "memoryMib": 32768},
    "maxRetryCount": 1
  }}],
  "allocationPolicy": {
    "instances": [{"policy": {"machineType": "e2-standard-8", "provisioningModel": "SPOT"}}],
    "location": {"allowedLocations": ["regions/${REGION}"]}
  },
  "logsPolicy": {"destination": "CLOUD_LOGGING"}
}
JSON
