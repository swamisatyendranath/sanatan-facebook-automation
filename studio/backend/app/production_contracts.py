"""Typed production contracts for the Sanatan AI Video Studio.

These schemas are the stable Phase 1 boundary between the Director, scene
production jobs, character continuity, voice assignment and render workers.
They intentionally contain metadata and prompts, never media binaries.
"""
from __future__ import annotations

from enum import Enum
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class ClaimKind(str, Enum):
    SCRIPTURAL_TEXT = "scriptural_text"
    TRADITIONAL_BELIEF = "traditional_belief"
    HISTORICAL_CLAIM = "historical_claim"
    MODERN_INTERPRETATION = "modern_interpretation"


class ClaimLedgerEntry(StrictModel):
    claim_id: str = Field(min_length=1, max_length=80)
    claim: str = Field(min_length=1, max_length=2000)
    classification: ClaimKind
    source_title: str | None = Field(default=None, max_length=300)
    source_reference: str | None = Field(default=None, max_length=1000)
    confidence: Literal["high", "medium", "low", "unverified"] = "unverified"
    narration_wording: str | None = Field(default=None, max_length=2000)


class CharacterBible(StrictModel):
    character_id: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{1,79}$")
    version: int = Field(default=1, ge=1)
    display_name: str = Field(min_length=1, max_length=120)
    tradition_note: str = Field(min_length=1, max_length=1000)
    visual_identity: dict[str, str]
    fixed_attributes: list[str] = Field(min_length=1, max_length=30)
    continuity_rules: list[str] = Field(min_length=1, max_length=30)
    negative_constraints: list[str] = Field(default_factory=list, max_length=30)
    reference_assets: list[str] = Field(default_factory=list, max_length=20)
    approval_status: Literal["draft", "approved", "retired"] = "draft"


class VoiceSegment(StrictModel):
    segment_id: str = Field(min_length=1, max_length=80)
    scene_number: int = Field(ge=1)
    text: str = Field(min_length=1, max_length=5000)
    role: Literal["narration", "dialogue", "chant", "sfx"]
    language: str = Field(default="Hindi", max_length=40)
    voice_source: Literal["ai_voice", "user_owned_voice", "licensed_voice"] = "ai_voice"
    voice_id: str | None = Field(default=None, max_length=120)
    emotion: str = Field(default="devotional, dignified", max_length=160)
    pace: Literal["slow", "measured", "natural", "energetic"] = "measured"
    requires_lip_sync: bool = False
    consent_recorded: bool = False

    @model_validator(mode="after")
    def validate_voice_consent(self):
        if self.voice_source == "user_owned_voice" and not self.consent_recorded:
            raise ValueError("A user-owned voice requires explicit recorded consent.")
        if self.role == "narration" and self.requires_lip_sync:
            raise ValueError("Off-screen narration must not request lip-sync.")
        return self


class SceneManifest(StrictModel):
    scene_number: int = Field(ge=1)
    duration_seconds: int = Field(ge=1, le=60)
    purpose: str = Field(min_length=1, max_length=500)
    narration: str = Field(default="", max_length=5000)
    dialogue: str | None = Field(default=None, max_length=3000)
    character_ids: list[str] = Field(default_factory=list, max_length=10)
    visual_prompt: str = Field(min_length=1, max_length=5000)
    motion_prompt: str = Field(min_length=1, max_length=5000)
    camera_plan: str = Field(default="", max_length=1000)
    lighting: str = Field(default="", max_length=1000)
    sound_design: str = Field(default="", max_length=1500)
    continuity_notes: str = Field(default="", max_length=1500)
    lip_sync_required: bool = False


class ProductionDirectorPlan(StrictModel):
    schema_version: Literal["1.0"] = "1.0"
    title: str = Field(min_length=1, max_length=200)
    language: str = Field(default="Hindi", max_length=40)
    target_duration_seconds: int = Field(ge=15, le=3600)
    aspect_ratio: Literal["9:16", "16:9"] = "9:16"
    documentary_thesis: str = Field(min_length=1, max_length=2000)
    opening_hook: str = Field(min_length=1, max_length=1000)
    chapter_outline: list[str] = Field(min_length=1, max_length=30)
    full_narration: str = Field(min_length=1, max_length=30000)
    claim_ledger: list[ClaimLedgerEntry] = Field(default_factory=list, max_length=100)
    character_bibles: list[CharacterBible] = Field(default_factory=list, max_length=20)
    scenes: list[SceneManifest] = Field(min_length=1, max_length=150)
    voice_segments: list[VoiceSegment] = Field(default_factory=list, max_length=300)
    thumbnail_prompt: str = Field(default="", max_length=3000)
    editorial_notes: list[str] = Field(default_factory=list, max_length=50)

    @model_validator(mode="after")
    def validate_scene_manifest(self):
        numbers = [scene.scene_number for scene in self.scenes]
        if len(numbers) != len(set(numbers)):
            raise ValueError("Scene numbers must be unique.")
        total = sum(scene.duration_seconds for scene in self.scenes)
        if total > self.target_duration_seconds * 1.25:
            raise ValueError("Scene durations exceed the target duration by more than 25%.")
        known_ids = {character.character_id for character in self.character_bibles}
        for scene in self.scenes:
            unknown = set(scene.character_ids) - known_ids
            if unknown:
                raise ValueError(f"Scene {scene.scene_number} references unknown character IDs: {sorted(unknown)}")
        return self


class ProductionJobState(str, Enum):
    BRIEF_SAVED = "brief_saved"
    RESEARCHING = "researching"
    SCRIPT_READY = "script_ready"
    CHARACTER_BIBLE_READY = "character_bible_ready"
    STORYBOARD_READY = "storyboard_ready"
    ASSETS_GENERATING = "assets_generating"
    VOICE_READY = "voice_ready"
    ASSEMBLY_READY = "assembly_ready"
    QUALITY_CHECK = "quality_check"
    EXPORT_READY = "export_ready"
    PAUSED_PROVIDER_UNAVAILABLE = "paused_provider_unavailable"
    FAILED = "failed"


class ProviderCapabilities(StrictModel):
    provider_id: str
    configured: bool = False
    enabled: bool = False
    supports_text_to_video: bool = False
    supports_image_to_video: bool = False
    supports_reference_images: bool = False
    supports_lip_sync: bool = False
    max_clip_seconds: int | None = Field(default=None, ge=1, le=600)
    max_resolution: str | None = None
    availability: Literal["unknown", "available", "queued", "unavailable", "disabled"] = "unknown"
    free_tier_confirmed: bool = False
    notes: str = ""
