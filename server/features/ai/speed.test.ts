import { describe, expect, test } from "bun:test";
import { parseMetrics, since, speedOf } from "./speed.ts";

const TEXT = [
  "# HELP llamacpp:prompt_tokens_total Number of prompt tokens processed.",
  "# TYPE llamacpp:prompt_tokens_total counter",
  "llamacpp:prompt_tokens_total 65503",
  "llamacpp:prompt_tokens_cached_total 644987",
  "llamacpp:prompt_seconds_total 15.0724",
  "llamacpp:tokens_predicted_total 14866",
  "llamacpp:tokens_predicted_seconds_total 66.1757",
  "llamacpp:spec_decode_num_draft_tokens_total 12764",
  "llamacpp:spec_decode_num_accepted_tokens_total 8472",
  'llamacpp:spec_decode_num_accepted_tokens_per_pos_total{position="0"} 4870',
  "llamacpp:requests_processing 0",
].join("\n");

describe("engine speed", () => {
  test("reads the counters of a real b13171 /metrics answer", () => {
    expect(parseMetrics(TEXT)).toEqual({
      promptTokens: 65503,
      promptSeconds: 15.0724,
      genTokens: 14866,
      genSeconds: 66.1757,
      drafted: 12764,
      accepted: 8472,
    });
    const s = speedOf(parseMetrics(TEXT) ?? ({} as never));
    expect(s).toEqual({
      genTps: 224.6,
      promptTps: 4345.9,
      genTokens: 14866,
      promptTokens: 65503,
      acceptance: 0.664,
    });
  });

  test("without a drafter there is no acceptance; a missing counter or a bad number is none", () => {
    const plain = TEXT.split("\n")
      .filter((l) => !l.includes("spec_decode"))
      .join("\n");
    expect(speedOf(parseMetrics(plain) ?? ({} as never)).acceptance).toBeNull();
    expect(parseMetrics(TEXT.replace(/^llamacpp:tokens_predicted_total.*$/m, ""))).toBeNull();
    expect(parseMetrics(TEXT.replace("66.1757", "NaN"))).toBeNull();
    expect(parseMetrics("<html>not found</html>")).toBeNull();
  });

  test("the difference from the reading before; a counter that went down starts over", () => {
    const a = {
      promptTokens: 10,
      promptSeconds: 1,
      genTokens: 5,
      genSeconds: 1,
      drafted: 0,
      accepted: 0,
    };
    const b = { ...a, promptTokens: 30, genTokens: 25, genSeconds: 1.5 };
    expect(since(b, a)).toEqual({
      ...a,
      promptTokens: 20,
      promptSeconds: 0,
      genTokens: 20,
      genSeconds: 0.5,
    });
    expect(since(a, b)).toEqual(a);
    expect(since(a, null)).toEqual(a);
    expect(speedOf(since(b, a))).toMatchObject({ genTps: 40, promptTps: null });
  });
});
