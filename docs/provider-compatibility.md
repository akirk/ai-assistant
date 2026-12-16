# Provider compatibility checks

The Tests workflow runs the JavaScript suite on pull requests, pushes to main,
and every Monday at 07:23 UTC on Node.js 22 and 24. It can also be started
manually from GitHub Actions. Scheduled runs start after this workflow reaches
the default branch. PHP tests continue to run on pushes, pull requests, and
manual runs.

Run the same JavaScript checks locally with:

```sh
node --test tests/*.test.js
```

These tests need no provider credentials and make no live model requests.
They exercise OpenAI, Anthropic, and Ollama/LM Studio integration behavior using
captured requests and simulated responses. OpenAI Responses tool rounds check
the serialized payload after shared helpers for both direct and proxy transport,
including base, dated, and newer model names. This catches regressions such as
adding Chat Completions parameters after Responses conversion.

## Limits and new models

An offline pass establishes compatibility with the contracts encoded in the
tests. It does not confirm that a provider accepts a request today, that a model
exists or is available to an account, or that its tool calls work in production.
Running unchanged tests on a schedule cannot discover server-side changes.
Local inference is also simulated; these jobs do not start Ollama or LM Studio.

When supporting a new model, check the provider's current documentation for its
endpoint, supported parameters, and tool/reasoning restrictions. Add the model
to the relevant transport tests and update response fixtures if its protocol
changes. A new model name alone does not establish support. An authenticated
smoke test is needed to verify real inference and a tool round trip; this
workflow deliberately does not claim that coverage.

Upstream public schemas and model catalogs can support a separate drift monitor
without API keys, but changes there are review signals rather than proof of
model compatibility. They may also lag a rollout or omit model-specific rules.

## Model cases reviewed December 16, 2026

The Responses tool-round matrix includes GPT-6.3 Astra, GPT-6.2 Astra/Sol,
GPT-6.1 Sol, GPT-6 Sol/Luna, a dated GPT-6 Sol ID, and GPT-5.6 Sol.
Summary coverage includes GPT-6.3 Astra and GPT-6.2 Sol alongside older cases.
Anthropic request construction covers Claude Fable 5.2, Opus 5.5, Sonnet 5.5,
and Haiku 5.5, retaining Sonnet 4.6 as a regression case.

Model IDs were checked against the [OpenAI latest-model guide](https://developers.openai.com/api/docs/guides/latest-model)
and [Claude model overview](https://platform.claude.com/docs/en/models/overview).
These remain offline protocol tests, not live model certification.
