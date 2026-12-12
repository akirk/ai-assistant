# Working with local LLMs

AI Assistant makes provider requests directly from the browser. A WordPress site can therefore use a model server running on the user's device, including LM Studio or Ollama. The chat runtime and model interaction loop run in JavaScript, while tools that access WordPress data or perform server-side actions execute in the site's PHP context through authenticated requests. Some tools run in the browser instead, for instance to inspect the DOM of the current page. WordPress abilities can also provide browser-side implementations.

AI Assistant gives local models the same enabled tool set as cloud models. To help constrained models use those tools effectively, the plugin keeps requests focused and manages how much information each step adds to the conversation.

## Local LLMs often have smaller context windows

A model's advertised maximum context is different from the context its server allocates. For example, a server might load a model capable of 262,144 tokens with only 8,192 tokens. Larger context windows require more RAM or GPU memory, and model servers may use smaller preconfigured defaults. AI Assistant uses the loaded context size when available to adapt how much information it sends to the model.

AI Assistant combines several strategies to make effective use of the available context:

- **[Keep the system prompt focused](#keep-the-system-prompt-focused):** Provide brief guidance and plugin-topic hints, then load detailed instructions as needed.
- **[Discover capabilities on demand](#discover-capabilities-on-demand):** Let the model look up relevant tool details.
- **[Retrieve focused information](#retrieve-only-what-the-task-needs):** Encourage requests for relevant records, pages, or file excerpts.
- **[Delegate focused investigations](#delegate-focused-investigations-to-subagents):** Let subagents gather information separately and return concise findings.
- **[Compact large results](#compact-large-results-and-inspect-details-later):** Send concise previews and let the model inspect omitted details.
- **[Keep useful working context](#keep-useful-working-context):** Retain relevant results and remove outdated information.
- **[Reshape repeated tool exchanges](#reshape-repeated-tool-exchanges):** Keep the first request with a smaller result and remove duplicate exchanges from the next model request.
- **[Summarize and trim older history](#summarize-and-trim-older-history):** Preserve goals, decisions, and findings, then trim older exchanges when necessary to fit the available context.
- **[Recover and bound repeated work](#recover-from-errors-and-stop-loops):** Retry context errors with smaller requests and stop unproductive tool loops.

## Keep the system prompt focused

AI Assistant gives the model core guidance and brief context about the site and current page. Plugins can contribute a short list of topics they handle, helping the model recognize when their capabilities could answer the user's question. For example, a plugin might advertise “invoices, billing, payments” without including its full documentation or every action it supports.

The plugin directs the model to use these hints to discover relevant abilities and fetch their details. It introduces skills through short summaries and lets the model load full instructions when a task calls for them. This approach leaves more context for the conversation and useful tool results. Plugins can also extend the prompt, so concise contributions matter as users add more plugins.

## Discover capabilities on demand

AI Assistant lets the model discover what WordPress and its plugins can do without sending detailed instructions for every available action with every request. The model first asks for a brief list of relevant actions, then looks up the inputs needed for the action it chooses. It can learn how to perform the task without filling its context with unrelated capabilities.

Users can further reduce tool overhead by choosing a narrower tool set in the plugin settings.

## Retrieve only what the task needs

AI Assistant encourages the model to ask for the information it needs for the next step. For example, it can request the relevant paragraph from an article instead of reading the whole post, or inspect one function before editing a file. Tools support reading selected portions and searching within files, while plugin abilities can filter records and return results in smaller batches.

For short tasks, focused retrieval can keep requests within a small context window throughout the exchange, without invoking summarization or overflow recovery.

## Delegate focused investigations to subagents

By design, LLMs don't remember previous messages. AI Assistant therefore has to send the conversation context the model needs again with every request, including when reporting tool-call results. Without strategies such as summarization and trimming, that means resending the full conversation history. As the conversation grows, that accumulated context takes up more of the available window.

To avoid that for specific investigations, AI Assistant lets the model invoke a subagent and receive its findings. The subagent works in a fresh context with the investigation task, a short task-specific system prompt, selected site or page hints, and a restricted tool set. It does not inherit the main conversation's history.

A subagent can inspect a codebase, recall earlier conversations, or examine the current page, carrying only its own investigation history between requests. The plugin limits its tool-call rounds and keeps its work read-only.

The subagent returns a concise report with findings and sources. AI Assistant adds that report to the main conversation without adding the full intermediate tool results. The subagent consumes additional tokens for its own requests and responses, but reduces the investigation's impact on the main conversation's context window. With a local model, token billing may not matter; keeping the investigation within the available context still does.

## Compact large results and inspect details later

A tool can return unexpectedly large amounts of information. Fetching a long blog post, for example, can produce a result that exhausts the model's context window on its own, before accounting for the conversation. AI Assistant compacts oversized tool results before sending them to the model. It includes previews, information about the result's structure, and markers that identify omitted details. When the server reports its loaded context size, the plugin also adjusts result limits to that budget, helping prevent one result from dominating the request.

The plugin temporarily keeps original results in the browser so the model can inspect details that the compact version leaves out. The model can ask to inspect a specific part of an earlier result, search within it, or read it in smaller chunks. Reloading the page clears these results, and the plugin may discard older ones as it gathers new information. The model may then need to read the original source again.

Before limiting array lengths, the plugin tries to preserve every record by shortening large string fields shared by all objects in an array. This is structural: it does not depend on field names such as `content` or `body`. It selects the largest shared preview allowance that fits the result budget, including retrieval hints, while retaining at least 256 characters per preview. If those previews still do not fit, the existing structural compaction applies. The full values remain available through `inspect_tool_result` using the original array indexes and field paths.

## Keep useful working context

Once the model has used a large tool result, AI Assistant can leave it out of later requests while retaining useful smaller results, such as task instructions and the inputs a plugin action accepts. It also retains recent file excerpts to help the model avoid reading the same passages repeatedly. When a file changes, the plugin stops reusing outdated excerpts so the model can read the current content.

## Reshape repeated tool exchanges

When a model asks for the same information again, appending another copy of a large result can make context pressure worse. This can happen when a local model server handles context overflow by truncating earlier material, such as the middle of the conversation, leaving the model without a result it already requested.

Because the model has no independent memory of earlier requests, AI Assistant controls the conversation history it sees next. We can do more than shorten that history: we can revise how an earlier exchange appears. When the model repeats a request, we can omit the duplicate exchange and give the first request a smaller, more useful result. On the next inference, the model has no separate recollection that it asked twice. The saved transcript still records what actually happened.

AI Assistant takes a different approach for eligible repeated read-only calls: it rebuilds the next outgoing request as though the model had asked only once. It keeps the first tool call, replaces that call's result with a compacted version, and removes the duplicate call/result pairs. The model gets another chance to use a smaller answer without carrying the repeated exchanges in its context.

The plugin can reuse a successful earlier result instead of executing the tool again. It keeps already-small results unchanged when compaction would add overhead, and supplies inspection hints for compacted results so the model can request specific details.

AI Assistant applies this within the same user turn, preserves changed results, and resets reuse after a potentially mutating call. It changes the outgoing model context while retaining the saved transcript. It also deduplicates identical calls within a single response, keeping tool calls and results aligned.

## Summarize and trim older history

As the conversation grows, AI Assistant can replace older exchanges with a summary that preserves the user's goals, decisions, important findings, and unfinished work. The model can continue from those essentials without carrying every earlier message and tool result. The plugin keeps recent exchanges together so the model can still follow the current task.

When it knows the loaded context size, AI Assistant starts summarizing sooner for smaller windows. Summarization itself requires a model request; if that request cannot fit the known window or fails, the plugin can still compact results and trim older exchanges.

If a request still exceeds its budget, AI Assistant removes older exchanges. When it knows the local model's window size, it keeps the latest user request and the tool exchanges that follow it together. Trimming changes the outgoing request without deleting the saved transcript, though the plugin may already have compacted stored tool results.

If the current turn, system prompt, and tools still exceed the estimated allowance, AI Assistant stops before sending. It suggests reducing input or enabled tools, starting a fresh chat, or increasing the server's loaded context. A single long tool workflow can still reach this limit.

## Recover from errors and stop loops

When a provider rejects a request because it exceeds a context limit, AI Assistant recognizes supported error responses and retries once with more compact results and a smaller request budget.

AI Assistant warns when the model keeps repeating eligible tool requests after compaction. It also enforces configurable tool-round limits and stops workflows after consecutive failed rounds. These controls limit repeated work, but they cannot ensure correct reasoning or detect every case where a server silently truncates context.

## Practical limits

AI Assistant aims to give a constrained model enough relevant information to complete the next step. Focused tasks with concise tool results suit this approach well. Longer conversations and broad investigations require more selection, compaction, or a larger loaded context.

The plugin estimates context usage rather than counting tokens with the model's tokenizer. These strategies reduce pressure on the available window; they do not make every workflow fit, regardless of the model's parameter count or advertised maximum context.

## Summary

AI Assistant helps constrained models work effectively by keeping prompts focused, loading details on demand, giving subagents independent context, and managing the information it carries between steps. For models with small context windows, these strategies can make the difference between completing a task and being unable to fit the information needed to proceed.

The same approach can also reduce cloud-model token costs by limiting repeated context and redundant tool results. Subagents can investigate without resending a long parent conversation at every step, then return concise findings. Delegation and summarization add their own model requests, so the savings depend on the task.
