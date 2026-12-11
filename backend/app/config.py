from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT_DIR = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(str(ROOT_DIR / ".env"), ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    pipeline_version: str = "0.2.0"

    openai_api_key: str = ""
    tavily_api_key: str = ""
    typesafe_api_key: str = ""

    openai_model: str = "gpt-4o"
    openai_vision_model: str = "gpt-4o"

    typesafe_api_base_url: str = "https://api.typesafe.ai/v1"
    jev_model: str = "jev-latest"
    jev_temperature: float = 1.0
    jev_timeout_seconds: float = 20.0

    max_claims: int = 8
    tavily_max_results: int = 5
    evidence_sufficiency_threshold: float = 0.5
    checkability_threshold: float = 0.5
    unverified_max_score: int = 25

    provider_max_retries: int = 2
    provider_retry_base_delay: float = 0.5

    telemetry_log_path: str = ""

    trusted_domains: str = ""
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"

    @property
    def trusted_domain_list(self) -> list[str]:
        return [d.strip() for d in self.trusted_domains.split(",") if d.strip()]

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
