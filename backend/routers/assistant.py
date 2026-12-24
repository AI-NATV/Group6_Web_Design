"""Suggested analyses for a dataset, and the optional chat that runs them."""

from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from backend import config
from backend.database import SessionDep
from backend.rate_limit import assistant_daily_limit, assistant_limit
from backend.routers.datasets import NOT_FOUND, get_owned_dataset
from backend.routers.forecast import run_and_save
from backend.security import AUTH_ERRORS, CurrentUser
from backend.services import assistant_service

router = APIRouter(prefix="/datasets", tags=["assistant"], responses={401: AUTH_ERRORS[401]})


class ChatTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=4000)


class ChatQuestion(BaseModel):
    message: str = Field(min_length=1, max_length=1000, pattern=r"\S")
    history: list[ChatTurn] = Field(default_factory=list, max_length=12)


class AssistantInfo(BaseModel):
    enabled: bool  # False: no API key on this server, only the suggestions work
    provider: str  # "claude", "gemini" or "": the page tells the user where questions are sent
    suggestions: list[dict[str, Any]]


class ChatAnswer(BaseModel):
    reply: str
    results: list[dict[str, Any]]  # {"type": "chart", "visual"} or {"type": "forecast", "result"}


@router.get("/{dataset_id}/assistant", response_model=AssistantInfo, responses=NOT_FOUND,
            summary="Analyses that fit this dataset, and whether the chat is available")
def read_assistant(dataset_id: int, session: SessionDep, user: CurrentUser) -> AssistantInfo:
    dataset = get_owned_dataset(session, dataset_id, user)
    return AssistantInfo(enabled=bool(config.ASSISTANT_PROVIDER), provider=config.ASSISTANT_PROVIDER,
                         suggestions=assistant_service.suggestions(dataset))


@router.post("/{dataset_id}/assistant", response_model=ChatAnswer, summary="Ask a question about this dataset",
             responses={**NOT_FOUND, 429: {"description": "Too many questions"}, 503: {"description": "Chat not available"}})
def ask_assistant(dataset_id: int, question: ChatQuestion, request: Request, session: SessionDep, user: CurrentUser) -> ChatAnswer:
    dataset = get_owned_dataset(session, dataset_id, user)
    if not config.ASSISTANT_PROVIDER:
        raise HTTPException(status_code=503, detail="The chat is not available on this server.")
    assistant_limit(request)
    assistant_daily_limit(request)
    try:
        return ChatAnswer(**assistant_service.answer(
            dataset, question.message, [turn.model_dump() for turn in question.history],
            lambda task: run_and_save(session, dataset, task)))
    except assistant_service.AssistantError as error:
        raise HTTPException(status_code=error.status, detail=str(error)) from error
