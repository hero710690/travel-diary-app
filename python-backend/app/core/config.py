from typing import List, Union
from pydantic_settings import BaseSettings
from pydantic import validator
import os


class Settings(BaseSettings):
    # Database Configuration
    DATABASE_TYPE: str = "mongodb"  # "mongodb", "dynamodb", or "firestore"

    # MongoDB (for local development)
    MONGODB_URL: str = "mongodb://localhost:27017/travel_diary"
    DATABASE_NAME: str = "travel_diary"

    # DynamoDB (for AWS deployment)
    # AWS_REGION is automatically provided by Lambda runtime
    AWS_REGION: str = os.getenv("AWS_REGION", "us-east-1")
    USERS_TABLE: str = "travel-diary-users"
    TRIPS_TABLE: str = "travel-diary-trips"
    SESSIONS_TABLE: str = "travel-diary-sessions"

    # Firestore (for GCP deployment)
    GCP_PROJECT_ID: str = "jean-project-492204"
    USERS_COLLECTION: str = "users"
    TRIPS_COLLECTION: str = "trips"
    SESSIONS_COLLECTION: str = "sessions"
    
    # JWT
    SECRET_KEY: str = "your-secret-key-change-this-in-production"
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 30
    
    # API
    API_V1_STR: str = "/api/v1"
    PROJECT_NAME: str = "Travel Diary API"
    VERSION: str = "1.0.0"
    
    # CORS
    BACKEND_CORS_ORIGINS: Union[str, List[str]] = [
        "http://localhost:3000",
        "https://localhost:3000",
        "http://localhost:3001",
        "https://localhost:3001",
        "https://trip-diary.web.app",
        "https://trip-diary.firebaseapp.com"
    ]
    
    @validator("BACKEND_CORS_ORIGINS", pre=True)
    def assemble_cors_origins(cls, v):
        if isinstance(v, str):
            if v.startswith("[") and v.endswith("]"):
                # Handle JSON-like string
                import json
                try:
                    return json.loads(v)
                except:
                    pass
            # Handle comma-separated string
            return [i.strip() for i in v.split(",")]
        elif isinstance(v, list):
            return v
        return [str(v)]
    
    # Environment
    ENVIRONMENT: str = "development"
    DEBUG: bool = True
    
    # External APIs
    GOOGLE_MAPS_API_KEY: str = ""

    # AI - Gemini on Vertex AI, authenticated via Application Default Credentials (no API key)
    GEMINI_MODEL: str = "gemini-3.8-flash"
    GEMINI_LOCATION: str = "global"

    class Config:
        env_file = ".env"
        case_sensitive = True


settings = Settings()
