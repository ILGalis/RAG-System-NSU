from typing import Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field


class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    first_name: str = Field(min_length=1, max_length=100)
    last_name:  str = Field(min_length=1, max_length=100)

class RegisterResponse(BaseModel):
    status: Literal["pending_verification"] = "pending_verification"
    message: str
    registration_id: int

class VerifyEmailRequest(BaseModel):
    token: str
    registration_id : int

class ResendVerificationRequest(BaseModel):
    email: EmailStr
    registration_id : int

    
class LoginRequest(BaseModel):
    email: EmailStr
    password: str

class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    email: EmailStr
    first_name: str
    last_name: str
    role: Literal["teacher", "student"]
    
class DeleteAccountRequest(BaseModel):
    password: str