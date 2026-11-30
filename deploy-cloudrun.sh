#!/bin/bash
set -e

PROJECT_ID="jean-project-492204"
REGION="asia-northeast1"
SERVICE_NAME="travel-diary-api"
REPO_NAME="travel-diary-backend"
IMAGE_NAME="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO_NAME}/api:latest"

echo "=== Deploying Travel Diary API to Cloud Run ==="

# Step 1: Build and push Docker image via Cloud Build (Dockerfile.cloudrun, so --tag can't be used)
echo "Building Docker image..."
BUILD_CONFIG=$(mktemp)
cat > "${BUILD_CONFIG}" <<EOF
steps:
  - name: gcr.io/cloud-builders/docker
    args: ['build', '-t', '${IMAGE_NAME}', '-f', 'Dockerfile.cloudrun', '.']
images: ['${IMAGE_NAME}']
EOF
gcloud builds submit python-backend \
    --config "${BUILD_CONFIG}" \
    --project "${PROJECT_ID}" \
    --region "${REGION}"
rm -f "${BUILD_CONFIG}"

# Step 2: Deploy to Cloud Run
# --update-env-vars / --update-secrets merge with what the service already has. Don't switch to --set-env-vars:
# it removes every variable not listed. SECRET_KEY lives in Secret Manager (secret travel-diary-jwt-secret).
echo "Deploying to Cloud Run..."
gcloud run deploy "${SERVICE_NAME}" \
    --image "${IMAGE_NAME}" \
    --platform managed \
    --region "${REGION}" \
    --project "${PROJECT_ID}" \
    --allow-unauthenticated \
    --service-account "travel-diary-run-sa@${PROJECT_ID}.iam.gserviceaccount.com" \
    --update-env-vars "^|^DATABASE_TYPE=firestore|GCP_PROJECT_ID=${PROJECT_ID}|ENVIRONMENT=production|DEBUG=false|API_V1_STR=/api/v1|PROJECT_NAME=Travel Diary API|VERSION=1.0.0|ALGORITHM=HS256|ACCESS_TOKEN_EXPIRE_MINUTES=30|BACKEND_CORS_ORIGINS=[\"https://trip-diary.web.app\",\"https://trip-diary.firebaseapp.com\"]" \
    --update-secrets "SECRET_KEY=travel-diary-jwt-secret:latest" \
    --memory 512Mi \
    --cpu 1 \
    --min-instances 0 \
    --max-instances 10 \
    --port 8080

# Step 3: Get the service URL
SERVICE_URL=$(gcloud run services describe "${SERVICE_NAME}" \
    --platform managed \
    --region "${REGION}" \
    --project "${PROJECT_ID}" \
    --format "value(status.url)")

echo ""
echo "=== Deployment Complete ==="
echo "Service URL: ${SERVICE_URL}"
echo "API Base:    ${SERVICE_URL}/api/v1"
echo "Health:      ${SERVICE_URL}/health"
echo "Docs:        ${SERVICE_URL}/docs"
echo ""
echo "Next: update client/.env.gcp with:"
echo "  REACT_APP_API_URL=${SERVICE_URL}/api/v1"
