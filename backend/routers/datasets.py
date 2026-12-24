"""Datasets: upload a CSV, then list, read, update and delete the saved copy."""

from __future__ import annotations

from datetime import date

from fastapi import APIRouter, File, HTTPException, Query, UploadFile, status
from sqlalchemy.orm import defer
from sqlmodel import Session, select

from backend.config import MAX_FILE_SIZE
from backend.database import SessionDep
from backend.db_models import Dataset, DatasetPublic, DatasetSummary, DatasetUpdate, Role, User, utc_now
from backend.security import AUTH_ERRORS, CurrentUser, check_owner
from backend.services.csv_service import CsvValidationError, parse_csv
from backend.services.overview_service import OverviewError, build_overview
from backend.services.sample_service import FILENAME as SAMPLE_FILENAME
from backend.services.sample_service import sample_csv


# Every dataset route needs a logged-in user (401); datasets are private to their owner (403).
router = APIRouter(prefix="/datasets", tags=["datasets"], responses={401: AUTH_ERRORS[401]})
NOT_FOUND = {404: {"description": "Dataset not found"}, 403: AUTH_ERRORS[403]}


def get_owned_dataset(session: Session, dataset_id: int, user: User) -> Dataset:
    """404 if the dataset does not exist, then 403 if it belongs to someone else (admins may access all)."""

    dataset = session.get(Dataset, dataset_id)
    if not dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")
    check_owner(dataset, user)
    return dataset


@router.post(
    "",
    response_model=DatasetPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Upload a CSV and save it as a dataset",
    responses={400: {"description": "Not a valid, non-empty CSV"}, 413: {"description": "File too large"}},
)
def create_dataset(session: SessionDep, user: CurrentUser, file: UploadFile = File(...)) -> Dataset:
    """Validate and parse a CSV file, store it, and return the saved dataset."""

    filename = file.filename or ""
    if not filename.lower().endswith(".csv"):
        raise HTTPException(status_code=400, detail="Only CSV files are supported.")

    # Read one byte past the limit so an oversized upload is rejected without loading all of it.
    contents = file.file.read(MAX_FILE_SIZE + 1)
    if not contents:
        raise HTTPException(status_code=400, detail="CSV file is empty.")
    if len(contents) > MAX_FILE_SIZE:
        raise HTTPException(status_code=413, detail="CSV file is too large (maximum 10 MB).")

    try:
        columns, records, raw_records, profiles = parse_csv(contents)
    except CsvValidationError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error

    dataset = Dataset(
        owner_id=user.id,  # the owner comes from the token, never from the request
        filename=filename,
        rows=len(records),
        columns=columns,
        data=records,
        raw_data=raw_records,
        profiles=profiles,
    )
    session.add(dataset)
    session.commit()
    session.refresh(dataset)
    return dataset


def sample_dataset(owner_id: int | None = None) -> Dataset:
    """The built-in synthetic sales data, parsed exactly like an upload."""

    columns, records, raw_records, profiles = parse_csv(sample_csv())
    return Dataset(owner_id=owner_id, filename=SAMPLE_FILENAME, rows=len(records), columns=columns,
                   data=records, raw_data=raw_records, profiles=profiles)


@router.post("/sample", response_model=DatasetPublic, status_code=status.HTTP_201_CREATED,
             summary="Add the built-in sample dataset to your account")
def create_sample_dataset(session: SessionDep, user: CurrentUser) -> Dataset:
    dataset = sample_dataset(user.id)
    session.add(dataset)
    session.commit()
    session.refresh(dataset)
    return dataset


@router.get("", response_model=list[DatasetSummary], summary="List your saved datasets (admins: all), newest first")
def list_datasets(
    session: SessionDep,
    user: CurrentUser,
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=20, ge=1, le=100),
) -> list[Dataset]:
    # Skip loading the row data: the list only needs names, sizes and dates.
    query = select(Dataset).options(
        defer(Dataset.data), defer(Dataset.raw_data), defer(Dataset.profiles), defer(Dataset.semantic_model),
    )
    if user.role != Role.admin:
        query = query.where(Dataset.owner_id == user.id)
    query = query.order_by(Dataset.created_at.desc(), Dataset.id.desc()).offset(offset).limit(limit)
    return session.exec(query).all()


@router.get("/{dataset_id}", response_model=DatasetPublic, summary="Get one dataset", responses=NOT_FOUND)
def read_dataset(dataset_id: int, session: SessionDep, user: CurrentUser) -> Dataset:
    return get_owned_dataset(session, dataset_id, user)


@router.get(
    "/{dataset_id}/overview",
    summary="KPIs, trend, breakdowns and findings, optionally for a period and one category",
    responses={**NOT_FOUND, 400: {"description": "Unknown column or an invalid period"}},
)
def read_overview(
    dataset_id: int,
    session: SessionDep,
    user: CurrentUser,
    start: date | None = None,
    end: date | None = None,
    measure: str | None = Query(default=None, max_length=200),
    dimension: str | None = Query(default=None, max_length=200),
    value: str | None = Query(default=None, max_length=500),
) -> dict:
    dataset = get_owned_dataset(session, dataset_id, user)
    try:
        return build_overview(dataset, start, end, measure, dimension, value)
    except OverviewError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@router.patch(
    "/{dataset_id}",
    response_model=DatasetPublic,
    summary="Update the semantic review or replace cleaned rows",
    responses={**NOT_FOUND, 400: {"description": "Unknown column"}},
)
def update_dataset(dataset_id: int, dataset_in: DatasetUpdate, session: SessionDep, user: CurrentUser) -> Dataset:
    dataset = get_owned_dataset(session, dataset_id, user)
    changes = dataset_in.model_dump(exclude_unset=True)
    known = set(dataset.columns)

    if "semantic_model" in changes:
        unknown = set(changes["semantic_model"]) - known
        if unknown:
            raise HTTPException(status_code=400, detail=f"Unknown column in semantic model: {sorted(unknown)[0]}")
        dataset.semantic_model = changes["semantic_model"]

    if "data" in changes:
        for index, row in enumerate(changes["data"], start=1):
            unknown = set(row) - known
            if unknown:
                raise HTTPException(status_code=400, detail=f"Row {index} has an unknown column: {sorted(unknown)[0]}")
        dataset.data = changes["data"]
        dataset.rows = len(changes["data"])

    dataset.updated_at = utc_now()
    session.add(dataset)
    session.commit()
    session.refresh(dataset)
    return dataset


@router.delete(
    "/{dataset_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a dataset and its saved visuals",
    responses=NOT_FOUND,
)
def delete_dataset(dataset_id: int, session: SessionDep, user: CurrentUser) -> None:
    session.delete(get_owned_dataset(session, dataset_id, user))
    session.commit()
