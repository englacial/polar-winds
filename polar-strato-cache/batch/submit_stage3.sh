#!/usr/bin/env bash
# Stage 3: statistics + viz products + manifest. Cheap; single task.
set -euo pipefail
IMAGE="${1:?usage: submit_stage3.sh IMAGE_URI}"
REGION=$(python3 -c "import yaml;print(yaml.safe_load(open('config/params.yaml'))['region'])")
gcloud batch jobs submit "psc-stage3-$(date +%s)" --location "$REGION" --config - <<JSON
{
  "taskGroups": [{"taskSpec": {
    "runnables": [
      {"container": {"imageUri": "${IMAGE}", "commands": ["psc.compute_stats"]}},
      {"container": {"imageUri": "${IMAGE}", "commands": ["psc.build_viz"]}},
      {"container": {"imageUri": "${IMAGE}", "commands": ["psc.contract"]}}
    ],
    "computeResource": {"cpuMilli": 16000, "memoryMib": 65536}
  }}],
  "allocationPolicy": {
    "instances": [{"policy": {"machineType": "n2-standard-16", "provisioningModel": "SPOT"}}],
    "location": {"allowedLocations": ["regions/${REGION}"]}
  },
  "logsPolicy": {"destination": "CLOUD_LOGGING"}
}
JSON
