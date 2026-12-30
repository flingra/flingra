from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


AccountStage = Literal["needs-verification", "needs-onboarding", "active"]
AudiencePreference = Literal["men", "women", "everyone"]
VerificationStatus = Literal["unverified", "pending", "verified", "rejected"]
VerificationDocumentType = Literal["NIN", "BVN", "voters-card"]
DojahVerificationStatus = Literal[
    "starting",
    "ongoing",
    "pending",
    "verified",
    "rejected",
    "failed",
    "abandoned",
]
AdminRole = Literal["super_admin", "admin", "reviewer", "safety_admin", "auditor"]
AdminPermission = Literal[
    "dashboard",
    "members",
    "verification_review",
    "safety_reports",
    "safety_reviews",
    "content_moderation",
    "live_stream_moderation",
    "meetup_disputes",
    "account_monitoring",
    "audit_read",
    "platform_audit",
    "finance_read",
    "finance_manage",
    "subscriptions",
    "gift_catalog",
    "privacy_requests",
    "admin_accounts",
]


class ApiErrorBody(BaseModel):
    code: str
    message: str


class ApiErrorResponse(BaseModel):
    error: ApiErrorBody


class DojahVerificationStartRequest(BaseModel):
    document_type: Literal["NIN", "BVN"] = Field(alias="documentType")
    consent: bool


class DojahVerificationStartResponse(BaseModel):
    verification_id: str = Field(serialization_alias="verificationId")
    verification_url: str = Field(serialization_alias="verificationUrl")
    status: DojahVerificationStatus


class DojahVerificationSummary(BaseModel):
    verification_id: str = Field(serialization_alias="verificationId")
    document_type: Literal["NIN", "BVN"] = Field(serialization_alias="documentType")
    status: DojahVerificationStatus
    verification_url: str | None = Field(default=None, serialization_alias="verificationUrl")
    provider_status: str | None = Field(default=None, serialization_alias="providerStatus")
    reason: str | None = None
    created_at: datetime = Field(serialization_alias="createdAt")
    completed_at: datetime | None = Field(default=None, serialization_alias="completedAt")


class DojahVerificationStatusResponse(BaseModel):
    configured: bool
    verification: DojahVerificationSummary | None


class SignUpRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    sex: Literal["man", "woman"]
    username: str = Field(min_length=3, max_length=30, pattern=r"^[a-zA-Z0-9_]+$")
    identifier: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=8, max_length=128)
    date_of_birth: date = Field(alias="dateOfBirth")
    accepted_terms: bool = Field(alias="acceptedTerms")
    referral_code: str | None = Field(default=None, alias="referralCode", max_length=64)

    @field_validator("username", mode="before")
    @classmethod
    def normalize_username(cls, value: object) -> object:
        if isinstance(value, str):
            normalized = value.strip()
            return (normalized[1:] if normalized.startswith("@") else normalized).lower()
        return value


class SignInRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    identifier: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=128)
    mfa_code: str | None = Field(default=None, alias="mfaCode", min_length=6, max_length=6)


class GoogleAuthRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    credential: str = Field(min_length=100, max_length=8192)
    nonce: str = Field(min_length=16, max_length=256)
    sex: Literal["man", "woman"] | None = None
    username: str | None = Field(default=None, min_length=3, max_length=30, pattern=r"^[a-zA-Z0-9_]+$")
    date_of_birth: date | None = Field(default=None, alias="dateOfBirth")
    accepted_terms: bool = Field(default=False, alias="acceptedTerms")
    referral_code: str | None = Field(default=None, alias="referralCode", max_length=64)
    mfa_code: str | None = Field(default=None, alias="mfaCode", min_length=6, max_length=6)

    @field_validator("username", mode="before")
    @classmethod
    def normalize_username(cls, value: object) -> object:
        if isinstance(value, str):
            normalized = value.strip()
            return (normalized[1:] if normalized.startswith("@") else normalized).lower()
        return value


class AdminLoginRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=128)
    mfa_code: str | None = Field(default=None, alias="mfaCode", min_length=6, max_length=6)


class AdminPasswordChangeRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=128, alias="currentPassword")
    new_password: str = Field(min_length=14, max_length=128, alias="newPassword")


class AdminMfaVerifyRequest(BaseModel):
    code: str = Field(min_length=6, max_length=6, pattern=r"^\d{6}$")


class AdminSessionResponse(BaseModel):
    admin_id: str = Field(serialization_alias="adminId")
    email: str
    role: AdminRole
    permissions: list[AdminPermission]


class AdminAccountUpdateRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    role: AdminRole | None = None
    disabled: bool | None = None
    permissions: list[AdminPermission] | None = None

    @model_validator(mode="after")
    def require_update(self) -> "AdminAccountUpdateRequest":
        if (
            self.role is None
            and self.disabled is None
            and "permissions" not in self.model_fields_set
        ):
            raise ValueError("At least one admin account field must be provided.")
        return self


class AdminAccountCreateRequest(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=14, max_length=128)
    role: AdminRole = "reviewer"
    permissions: list[AdminPermission] | None = None


class AdminReviewDecisionRequest(BaseModel):
    decision: Literal["approved", "rejected"]
    reason: str = Field(min_length=1, max_length=1000)


class StageResponse(BaseModel):
    stage: AccountStage


class SessionResponse(BaseModel):
    account_id: str = Field(serialization_alias="accountId")
    masked_contact: str = Field(serialization_alias="maskedContact")
    stage: AccountStage


class VerifyContactRequest(BaseModel):
    code: str = Field(min_length=1, max_length=12)


class TwoFactorCodeRequest(BaseModel):
    code: str = Field(min_length=1, max_length=12)


class PasswordResetRequest(BaseModel):
    identifier: str = Field(min_length=1, max_length=254)


class PasswordResetConfirmRequest(BaseModel):
    token: str = Field(min_length=1, max_length=256)
    password: str = Field(min_length=8, max_length=128)


class ProfileVideo(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    url: str = Field(min_length=1, max_length=2048)
    locked: bool | None = None
    preview_image: str | None = Field(
        default=None,
        validation_alias="previewImage",
        serialization_alias="previewImage",
        max_length=24_000,
        pattern=r"^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$",
    )
    price_naira: int | None = Field(
        default=None,
        validation_alias="priceNaira",
        serialization_alias="priceNaira",
        ge=1,
        le=3_000,
    )


class OwnProfileResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    id: str
    username: str
    username_change_available_at: datetime | None = Field(
        default=None, serialization_alias="usernameChangeAvailableAt"
    )
    display_name_change_available_at: datetime | None = Field(
        default=None, serialization_alias="displayNameChangeAvailableAt"
    )
    display_name: str = Field(serialization_alias="displayName")
    bio: str
    photos: list[str]
    videos: list[ProfileVideo] | None = None
    age_range: str = Field(serialization_alias="ageRange")
    area: str
    latitude: float | None = None
    longitude: float | None = None
    distance_km: float = Field(serialization_alias="distanceKm")
    interests: list[str]
    discoverable_by: AudiencePreference = Field(serialization_alias="discoverableBy")
    wants_to_discover: AudiencePreference = Field(serialization_alias="wantsToDiscover")
    gender: Literal["man", "woman"]
    identity: Literal["man", "woman", "private"]
    can_create_content: bool = Field(serialization_alias="canCreateContent")
    show_identity: bool = Field(serialization_alias="showIdentity")
    subscription_tier: Literal["free", "vip"] = Field(serialization_alias="subscriptionTier")
    moderation_status: Literal["approved", "pending", "rejected"] = Field(
        serialization_alias="moderationStatus"
    )
    two_factor_enabled: bool | None = Field(default=None, serialization_alias="twoFactorEnabled")
    two_factor_method: Literal["email", "authenticator"] | None = Field(
        default=None, serialization_alias="twoFactorMethod"
    )
    onboarding_complete: bool | None = Field(default=None, serialization_alias="onboardingComplete")
    document_verification: VerificationStatus | None = Field(
        default=None, serialization_alias="documentVerification"
    )
    document_type: VerificationDocumentType | None = Field(
        default=None, serialization_alias="documentType"
    )
    vip_expires_at: datetime | None = Field(default=None, serialization_alias="vipExpiresAt")
    location_sharing_enabled: bool = Field(
        default=False,
        serialization_alias="locationSharingEnabled",
    )
    show_on_map: bool = Field(default=False, serialization_alias="showOnMap")


class DiscoveryProfileResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    id: str
    username: str
    display_name: str = Field(serialization_alias="displayName")
    bio: str
    photos: list[str]
    videos: list[ProfileVideo] | None = None
    age_range: str = Field(serialization_alias="ageRange")
    area: str
    latitude: float | None = None
    longitude: float | None = None
    distance_km: float | None = Field(serialization_alias="distanceKm")
    interests: list[str]
    discoverable_by: AudiencePreference = Field(serialization_alias="discoverableBy")
    wants_to_discover: AudiencePreference = Field(serialization_alias="wantsToDiscover")
    identity: Literal["man", "woman", "private"]
    can_call: bool = Field(serialization_alias="canCall")
    show_identity: bool = Field(serialization_alias="showIdentity")
    subscription_tier: Literal["free", "vip"] = Field(serialization_alias="subscriptionTier")
    is_demo: bool = Field(default=False, serialization_alias="isDemo")


class ProfileSearchResult(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    id: str
    username: str
    display_name: str = Field(serialization_alias="displayName")
    photo: str | None


class LiveLocationUpdate(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)


class LocationSharingResponse(BaseModel):
    location_sharing_enabled: bool = Field(serialization_alias="locationSharingEnabled")


class DiscoveryFeedResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    items: list[DiscoveryProfileResponse]
    next_cursor: int | None = Field(serialization_alias="nextCursor")
    distance_expanded: bool = Field(default=False, serialization_alias="distanceExpanded")


class NearbyMapProfileResponse(BaseModel):
    id: str
    display_name: str = Field(serialization_alias="displayName")
    photo: str | None
    latitude: float
    longitude: float
    distance_km: float = Field(serialization_alias="distanceKm")


class NearbyMapResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    items: list[NearbyMapProfileResponse]
    next_cursor: int | None = Field(serialization_alias="nextCursor")


class OwnProfilePatch(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    username: str | None = Field(
        default=None, min_length=3, max_length=30, pattern=r"^[a-zA-Z0-9_]+$"
    )
    display_name: str | None = Field(default=None, alias="displayName", max_length=100)
    bio: str | None = Field(default=None, max_length=2000)
    photos: list[Annotated[str, Field(min_length=1, max_length=2048)]] | None = Field(
        default=None,
        max_length=10,
    )
    videos: list[ProfileVideo] | None = Field(default=None, max_length=10)
    distance_km: float | None = Field(default=None, alias="distanceKm", ge=0)
    area: str | None = Field(default=None, max_length=160)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    interests: list[Annotated[str, Field(min_length=1, max_length=100)]] | None = Field(
        default=None,
        max_length=30,
    )
    discoverable_by: AudiencePreference | None = Field(default=None, alias="discoverableBy")
    wants_to_discover: AudiencePreference | None = Field(default=None, alias="wantsToDiscover")
    identity: Literal["man", "woman", "private"] | None = None
    show_identity: bool | None = Field(default=None, alias="showIdentity")
    show_on_map: bool | None = Field(default=None, alias="showOnMap")

    @field_validator("username", mode="before")
    @classmethod
    def normalize_username(cls, value: object) -> object:
        if isinstance(value, str):
            normalized = value.strip()
            return (normalized[1:] if normalized.startswith("@") else normalized).lower()
        return value


class CurrentSessionResponse(SessionResponse):
    created_at: datetime = Field(serialization_alias="createdAt")


class MediaUploadResponse(BaseModel):
    media_id: str = Field(serialization_alias="mediaId")
    url: str
    content_type: Literal["image/jpeg", "video/mp4", "video/webm"] = Field(
        serialization_alias="contentType"
    )
    size_bytes: int = Field(serialization_alias="sizeBytes", ge=1)
