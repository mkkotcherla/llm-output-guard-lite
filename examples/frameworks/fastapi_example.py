from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from llm_output_guard_lite import create_output_guard


class OutputRequest(BaseModel):
    output: str


app = FastAPI()
guard = create_output_guard()


@app.post("/guard")
def check(body: OutputRequest) -> dict[str, str]:
    result = guard.check(body.output)
    if not result["allowed"]:
        raise HTTPException(status_code=422, detail="Output rejected")
    return {"output": result["sanitizedOutput"]}
