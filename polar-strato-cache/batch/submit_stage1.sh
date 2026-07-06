#!/usr/bin/env bash
# Stage 1: Cloud Batch array job, one task per year, Spot instances, us-central1.
# Usage: ./batch/submit_stage1.sh <IMAGE_URI>
set -euo pipefail
IMAGE="${1:?usage: submit_stage1.sh IMAGE_URI}"
CFG=config/params.yaml
REGION=$(python3 -c "import yaml;print(yaml.safe_load(open('$CFG'))['region'])")
YEARS=$(python3 -c "import yaml;print(len(yaml.safe_load(open('$CFG'))['years']))")

gcloud batch jobs submit "psc-stage1-$(date +%s)" --location "$REGION" --config - <<JSON
{
  "taskGroups": [{
    "taskCount": ${YEARS},
    "parallelism": ${YEARS},
    "taskSpec": {
      "runnables": [{"container": {
        "imageUri": "${IMAGE}",
        "commands": ["psc.extract"]
      }}],
      "computeResource": {"cpuMilli": 8000, "memoryMib": 32768},
      "maxRetryCount": 3
    }
  }],
  "allocationPolicy": {
    "instances": [{"policy": {"machineType": "n2-standard-8", "provisioningModel": "SPOT"}}],
    "location": {"allowedLocations": ["regions/${REGION}"]}
  },
  "logsPolicy": {"destination": "CLOUD_LOGGING"}
}
JSON
