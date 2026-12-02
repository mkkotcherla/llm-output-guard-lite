from llm_output_guard_lite import create_output_guard

guard = create_output_guard({"json": {"unquotedKeys": True, "required": ["email"]}})
result = guard.check('{email: "user@example.test"}')
assert result["allowed"]
print(result["sanitizedOutput"])
