local fixture = game:GetService("ReplicatedStorage"):FindFirstChild("BenchmarkFixture")
assert(fixture and fixture:IsA("ModuleScript"))
assert(game.PlaceId == 0, "Expected an unpublished local place")
local increment = require(fixture)
local start = os.clock()
local result = 0
for _ = 1, 100000 do
    result = increment(result)
end
assert(result == 100000)
print(string.format("BENCHMARK_LOCAL elapsed_seconds %.9f", os.clock() - start))
print("BENCHMARK_STUDIO_OK")
