"""One-click demo: a temporary guest account with sample data already loaded."""

from __future__ import annotations

import secrets
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, status
from sqlmodel import select

from backend import config
from backend.database import SessionDep
from backend.db_models import GUEST_DOMAIN, Aggregation, ChartType, Dataset, Token, User, Visual, as_utc, utc_now
from backend.rate_limit import demo_limit
from backend.routers.datasets import sample_dataset
from backend.security import create_access_token, hash_password

router = APIRouter(tags=["auth"])
GUEST_LIFETIME = timedelta(hours=24)


@router.post("/demo", response_model=Token, status_code=status.HTTP_201_CREATED, dependencies=[Depends(demo_limit)],
             summary="Create a guest account with sample data; it is deleted after 24 hours",
             responses={404: {"description": "Demo disabled"}, 429: {"description": "Too many attempts"}})
def start_demo(session: SessionDep) -> Token:
    if not config.DEMO_ENABLED:
        raise HTTPException(status_code=404, detail="The demo is not available on this server.")
    # Expired guests are removed whenever a new one arrives, so no scheduler is needed.
    for guest in session.exec(select(User).where(User.email.endswith(f"@{GUEST_DOMAIN}"))).all():
        if as_utc(guest.created_at) < utc_now() - GUEST_LIFETIME:
            session.delete(guest)
    # The password is random and never shown: the token is the only way in.
    user = User(email=f"guest-{secrets.token_hex(8)}@{GUEST_DOMAIN}", display_name="Guest",
                hashed_password=hash_password(secrets.token_urlsafe(32)))
    dataset: Dataset = sample_dataset()
    user.datasets = [dataset]
    dataset.visuals = [
        Visual(chart_type=ChartType.area, fields={"dimension": "date", "measure": "revenue", "grain": "month"}, position=0),
        Visual(chart_type=ChartType.bar, fields={"dimension": "region", "measure": "revenue", "series": "channel"}, position=1),
        Visual(chart_type=ChartType.hbar, fields={"dimension": "category", "measure": "unit_price"},
               aggregation=Aggregation.average, position=2),
    ]
    session.add(user)
    session.commit()
    session.refresh(user)
    return Token(access_token=create_access_token(str(user.id)))
