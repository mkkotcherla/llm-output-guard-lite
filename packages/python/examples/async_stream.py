import asyncio

from llm_output_guard_lite import create_output_guard


async def source():
    for text in ["Hello!\n", "Contact user@", "example.test"]:
        yield text


async def main():
    guard = create_output_guard({"streaming": "INCREMENTAL"})
    async for text in guard.wrap_stream_async(source()):
        print(text, end="")
    print()


asyncio.run(main())
