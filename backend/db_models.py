"""Database tables and the API schemas derived from them.

SQLModel combines SQLAlchemy (tables, sessions, queries) with Pydantic
(validation, JSON). ``table=True`` classes are real tables; the others are
request/response schemas, so the API never exposes more than it intends to.
"""

import re
from datetime import date, datetime, timezone
from enum import Enum
from typing import Any

from pydantic import field_validator, model_validator
from sqlalchemy import JSON, Column
from sqlmodel import Field, Relationship, SQLModel


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


class ChartType(str, Enum):  # stored in a 7-character column: keep new names short
    bar = "bar"
    hbar = "hbar"
    line = "line"
    area = "area"
    donut = "donut"
    pie = "pie"
    scatter = "scatter"


class Role(str, Enum):
    user = "user"
    admin = "admin"


class Aggregation(str, Enum):
    sum = "sum"
    average = "average"
    count = "count"
    min = "min"
    max = "max"


EMAIL_PATTERN = r"[a-z0-9._%+\-]+@[a-z0-9\-]+(\.[a-z0-9\-]+)*\.[a-z]{2,}"
PHONE_PATTERN = r"^\+?[0-9][0-9 .\-]{6,18}[0-9]$"
GUEST_DOMAIN = "guest.invalid"  # reserved for demo accounts; .invalid can never be a real address
AVATAR_MAX_CHARS = 200_000  # about 150 KB of image data after base64 encoding
AVATAR_TYPES = ("data:image/png;base64,", "data:image/jpeg;base64,", "data:image/webp;base64,")


# ---------- Tables ----------

class UserBase(SQLModel):
    # The email address is the sign-in name. It is stored in lower case, so
    # "Alice@Example.com" and "alice@example.com" are the same account.
    email: str = Field(index=True, unique=True, max_length=254)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        value = value.strip().lower()
        if len(value) > 254 or not re.fullmatch(EMAIL_PATTERN, value):
            raise ValueError("enter a valid email address, for example name@example.com")
        return value


class User(UserBase, table=True):
    """An account. Only the bcrypt hash of the password is stored."""

    id: int | None = Field(default=None, primary_key=True)
    hashed_password: str
    role: Role = Role.user
    created_at: datetime = Field(default_factory=utc_now)
    # Optional profile fields; they never affect login or ownership.
    display_name: str | None = Field(default=None, max_length=60)
    phone: str | None = Field(default=None, max_length=20)
    avatar: str | None = Field(default=None, max_length=AVATAR_MAX_CHARS)

    datasets: list["Dataset"] = Relationship(back_populates="owner", sa_relationship_kwargs={"cascade": "all, delete-orphan"})


class Dataset(SQLModel, table=True):
    """One uploaded CSV: parsed rows, the user's semantic review and its visuals."""

    id: int | None = Field(default=None, primary_key=True)
    owner_id: int = Field(foreign_key="user.id", index=True, ondelete="CASCADE")
    filename: str = Field(max_length=255)
    rows: int = Field(ge=0)
    columns: list[str] = Field(sa_column=Column(JSON, nullable=False))
    # ``data`` holds normalized values used for analysis; ``raw_data`` keeps the
    # file's original text so the Data workspace can show exactly what was uploaded.
    data: list[dict[str, Any]] = Field(sa_column=Column(JSON, nullable=False))
    raw_data: list[dict[str, Any]] = Field(sa_column=Column(JSON, nullable=False))
    profiles: dict[str, dict[str, Any]] = Field(default_factory=dict, sa_column=Column(JSON, nullable=False))
    semantic_model: dict[str, dict[str, Any]] = Field(default_factory=dict, sa_column=Column(JSON, nullable=False))
    created_at: datetime = Field(default_factory=utc_now)
    updated_at: datetime = Field(default_factory=utc_now)

    owner: User | None = Relationship(back_populates="datasets")
    visuals: list["Visual"] = Relationship(
        back_populates="dataset",
        sa_relationship_kwargs={"cascade": "all, delete-orphan", "order_by": "Visual.position"},
    )


class Visual(SQLModel, table=True):
    """A saved dashboard chart. Many visuals belong to one dataset (FK on the "many" side)."""

    id: int | None = Field(default=None, primary_key=True)
    dataset_id: int = Field(foreign_key="dataset.id", index=True, ondelete="CASCADE")
    chart_type: ChartType
    fields: dict[str, str] = Field(sa_column=Column(JSON, nullable=False))
    aggregation: Aggregation = Aggregation.sum
    date_filter: dict[str, Any] | None = Field(default=None, sa_column=Column(JSON, nullable=True))
    position: int = Field(default=0, ge=0)
    created_at: datetime = Field(default_factory=utc_now)

    dataset: Dataset | None = Relationship(back_populates="visuals")


def as_utc(value: datetime) -> datetime:
    # SQLite stores datetimes without a time zone; every stored value is UTC.
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value


class ForecastRun(SQLModel, table=True):
    """One saved forecast result, so the owner can review earlier runs later."""

    id: int | None = Field(default=None, primary_key=True)
    owner_id: int = Field(foreign_key="user.id", index=True, ondelete="CASCADE")
    dataset_id: int = Field(foreign_key="dataset.id", index=True, ondelete="CASCADE")
    time_column: str = Field(max_length=200)
    target_column: str = Field(max_length=200)
    horizon: int = Field(ge=1, le=90)
    selected_model: str = Field(max_length=40)
    features: list[str] = Field(default_factory=list, sa_column=Column(JSON, nullable=False))
    # The response without the long history series (the dataset itself keeps the data).
    result: dict[str, Any] = Field(sa_column=Column(JSON, nullable=False))
    created_at: datetime = Field(default_factory=utc_now)


class Feedback(SQLModel, table=True):
    """Public feedback submitted from the sign-in landing page."""

    id: int | None = Field(default=None, primary_key=True)
    full_name: str = Field(max_length=100)
    email: str = Field(max_length=254)
    message: str = Field(max_length=2000)
    created_at: datetime = Field(default_factory=utc_now, index=True)


# ---------- Account schemas ----------

class UserCreate(UserBase):
    """Registration body: no role field, so nobody can make themselves an admin."""

    password: str = Field(min_length=8)

    @field_validator("email")
    @classmethod
    def not_a_guest(cls, value: str) -> str:
        if value.strip().lower().endswith(f"@{GUEST_DOMAIN}"):
            raise ValueError("this address is reserved")
        return value

    @field_validator("password")
    @classmethod
    def fits_bcrypt(cls, value: str) -> str:
        # bcrypt ignores everything after 72 bytes; Vietnamese letters can take 3 bytes each.
        if len(value.encode("utf-8")) > 72:
            raise ValueError("must be at most 72 bytes")
        return value


class UserPublic(UserBase):
    """What the API returns about an account: never the password or its hash."""

    id: int
    role: Role
    created_at: datetime
    display_name: str | None = None
    phone: str | None = None
    avatar: str | None = None

    _utc = field_validator("created_at")(as_utc)


class UserUpdate(SQLModel):
    """PATCH /me body. The email cannot change here; every field is optional."""

    display_name: str | None = Field(default=None, max_length=60)
    phone: str | None = Field(default=None, max_length=20)

    @field_validator("display_name")
    @classmethod
    def clean_display_name(cls, value: str | None) -> str | None:
        value = (value or "").strip()
        return value or None

    @field_validator("phone")
    @classmethod
    def check_phone(cls, value: str | None) -> str | None:
        value = (value or "").strip()
        if not value:
            return None
        if not re.fullmatch(PHONE_PATTERN, value):
            raise ValueError("enter a phone number with 8 to 20 digits, spaces, '.', '-' or a leading '+'")
        return value


class AvatarUpdate(SQLModel):
    avatar: str = Field(max_length=AVATAR_MAX_CHARS)

    @field_validator("avatar")
    @classmethod
    def check_avatar(cls, value: str) -> str:
        if not value.startswith(AVATAR_TYPES):
            raise ValueError("avatar must be a PNG, JPEG or WebP image")
        return value


class AccountDelete(SQLModel):
    """DELETE /me body: the current password is required to confirm the deletion."""

    password: str = Field(min_length=1, max_length=72)


class Token(SQLModel):
    access_token: str
    token_type: str = "bearer"


class FeedbackCreate(SQLModel):
    full_name: str = Field(min_length=1, max_length=100)
    email: str = Field(min_length=3, max_length=254)
    message: str = Field(min_length=8, max_length=2000)

    @field_validator("full_name")
    @classmethod
    def clean_feedback_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("name cannot be blank")
        return value

    @field_validator("email")
    @classmethod
    def normalize_feedback_email(cls, value: str) -> str:
        value = value.strip().lower()
        if len(value) > 254 or not re.fullmatch(EMAIL_PATTERN, value):
            raise ValueError("enter a valid email address")
        return value

    @field_validator("message")
    @classmethod
    def clean_feedback_message(cls, value: str) -> str:
        value = value.strip()
        if len(value) < 8:
            raise ValueError("message must contain at least 8 characters")
        return value


class FeedbackReceipt(SQLModel):
    id: int
    created_at: datetime

    _utc = field_validator("created_at")(as_utc)


class FeedbackPublic(FeedbackReceipt):
    full_name: str
    email: str
    message: str


# ---------- Dataset schemas ----------

class DatasetSummary(SQLModel):
    """List view: everything except the (potentially large) row data."""

    id: int
    owner_id: int
    filename: str
    rows: int
    columns: list[str]
    created_at: datetime
    updated_at: datetime

    _utc = field_validator("created_at", "updated_at")(as_utc)


class DatasetPublic(DatasetSummary):
    data: list[dict[str, Any]]
    raw_data: list[dict[str, Any]]
    profiles: dict[str, dict[str, Any]]
    semantic_model: dict[str, dict[str, Any]]


class DatasetUpdate(SQLModel):
    """PATCH body: send only what changed. Fields are optional but never null."""

    semantic_model: dict[str, dict[str, Any]] | None = None
    data: list[dict[str, Any]] | None = None

    @field_validator("semantic_model", "data")
    @classmethod
    def not_null(cls, value):
        # Only runs when the client sends the field.
        if value is None:
            raise ValueError("cannot be null")
        return value


# ---------- Forecast run schemas ----------

class ForecastRunSummary(SQLModel):
    id: int
    dataset_id: int
    time_column: str
    target_column: str
    horizon: int
    selected_model: str
    features: list[str]
    created_at: datetime

    _utc = field_validator("created_at")(as_utc)


class ForecastRunPublic(ForecastRunSummary):
    result: dict[str, Any]


# ---------- Visual schemas ----------

REQUIRED_FIELDS = {kind: {"x", "y"} if kind == ChartType.scatter else {"dimension", "measure"} for kind in ChartType}
# "series" splits the marks by a second category; "grain" groups dates by day, week or month (not a column).
OPTIONAL_FIELDS = {kind: {"series", "grain"} for kind in (ChartType.bar, ChartType.line, ChartType.area)} | {
    kind: {"grain"} for kind in (ChartType.hbar, ChartType.pie, ChartType.donut)}
GRAINS = {"day", "week", "month"}


class VisualCreate(SQLModel):
    chart_type: ChartType
    fields: dict[str, str] = Field(schema_extra={"examples": [{"dimension": "region", "measure": "revenue"}]})
    aggregation: Aggregation = Aggregation.sum
    date_filter: dict[str, Any] | None = None

    @model_validator(mode="after")
    def fields_match_chart_type(self):
        expected = REQUIRED_FIELDS[self.chart_type]
        allowed = expected | OPTIONAL_FIELDS.get(self.chart_type, set())
        if not expected <= set(self.fields) <= allowed:
            raise ValueError(f"{self.chart_type.value} charts need exactly these fields: {', '.join(sorted(expected))}")
        if any(not column.strip() for column in self.fields.values()):
            raise ValueError("field names cannot be blank")
        if self.fields.get("grain", "day") not in GRAINS:
            raise ValueError("grain must be day, week or month")
        if self.date_filter is not None:
            if set(self.date_filter) not in ({"column", "dates"}, {"column", "start", "end"}):
                raise ValueError("date_filter must contain a column with either dates, or a start and an end")
            column = self.date_filter["column"]
            if not isinstance(column, str) or not column.strip():
                raise ValueError("date_filter column cannot be blank")
            is_range = "start" in self.date_filter
            dates = [self.date_filter["start"], self.date_filter["end"]] if is_range else self.date_filter["dates"]
            if not isinstance(dates, list) or any(not isinstance(value, str) for value in dates):
                raise ValueError("date_filter dates must be a list of strings")
            if is_range and dates[0] > dates[1]:
                raise ValueError("date_filter start must not be after its end")
            if not is_range and len(dates) != len(set(dates)):
                raise ValueError("date_filter dates must be unique")
            if any(date.fromisoformat(value).isoformat() != value for value in dates):
                raise ValueError("date_filter dates must use YYYY-MM-DD format")
        return self


class VisualPublic(VisualCreate):
    id: int
    dataset_id: int
    position: int
    created_at: datetime

    _utc = field_validator("created_at")(as_utc)


class VisualUpdate(SQLModel):
    """Move a visual to a new zero-based position on its dashboard."""

    position: int = Field(ge=0)
