const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadProvidersMixin(extraContext) {
    const aiAssistant = {};
    const context = {
        window: { aiAssistant },
        aiAssistantProviders: { available: {} },
        aiAssistantConfig: {},
        TextDecoder,
        URL,
        URLSearchParams,
        requestAnimationFrame(callback) {
            callback();
        },
        jQuery: {
            extend(target, ...sources) {
                return Object.assign(target, ...sources);
            }
        },
        console
    };
    Object.assign(context, extraContext || {});

    require('./wp-i18n')(context);
    vm.createContext(context);
    const source = fs.readFileSync(
        path.join(__dirname, '../assets/js/chat-providers.js'),
        'utf8'
    );
    vm.runInContext(source, context);
    if (extraContext && extraContext.includeExecution) {
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../assets/js/chat-execution.js'), 'utf8'), context);
    }
    return aiAssistant;
}

function createInputJQuery(initialValue) {
    const state = { value: initialValue || '' };

    function jQueryStub(selector) {
        if (selector !== '#ai-assistant-input') {
            return {
                val() {
                    return '';
                }
            };
        }

        return {
            val(value) {
                if (arguments.length === 0) {
                    return state.value;
                }
                state.value = value;
                return this;
            }
        };
    }

    jQueryStub.extend = function(target, source) {
        return Object.assign(target, source);
    };

    return { jQueryStub, state };
}

describe('repeated tool result compaction', function() {
    function setup(provider) {
        const assistant = loadProvidersMixin();
        const input = { action: 'list', category: 'cook-app' };
        function call(id, args) {
            return provider === 'anthropic'
                ? { role: 'assistant', content: [{ type: 'tool_use', id, name: 'ability', input: args }] }
                : { role: 'assistant', tool_calls: [{ id, function: { name: 'ability', arguments: JSON.stringify(args) } }] };
        }
        const completed = provider === 'anthropic'
            ? { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'first', content: '{}' }] }
            : { role: 'tool', tool_call_id: 'first', content: '{}' };
        assistant.messages = [
            { role: 'user', content: 'What is my latest recipe?' },
            call('first', input), completed,
            call('repeat', { category: 'cook-app', action: 'list' })
        ];
        const result = {
            id: 'repeat',
            result: {
                abilities: [{
                    id: 'cookbook/search-recipes',
                    annotations: { readonly: true, instructions: 'Call without input for latest recipes.' },
                    input_schema: { description: 'x'.repeat(20000) }
                }],
                count: 1, filter: 'cook-app'
            }
        };
        return { assistant, result };
    }

    for (const provider of ['openai', 'local', 'anthropic']) {
        it('shrinks repeated ability lists for ' + provider + ' while preserving IDs and inspection access', function() {
            const { assistant, result } = setup(provider);
            const original = JSON.stringify(result);
            assert.equal(assistant.isRepeatedToolRequest(result, provider), true);
            const compacted = assistant.compactRepeatedToolResult(result, provider);
            assert.ok(JSON.stringify(compacted).length < original.length / 2);
            assert.equal(compacted.abilities[0].id, 'cookbook/search-recipes');
            assert.equal(compacted.abilities[0].readonly, true);
            assert.equal(compacted._ai_assistant_compacted.inspect_tool_result.tool_use_id, 'repeat');
            assert.equal(JSON.stringify(result), original);
        });

        it('does not compact first calls or calls in a new user turn for ' + provider, function() {
            const { assistant, result } = setup(provider);
            assert.equal(assistant.isRepeatedToolRequest({ id: 'first' }, provider), false);
            assistant.messages.splice(3, 0, { role: 'user', content: 'List them again.' });
            assert.equal(assistant.isRepeatedToolRequest(result, provider), false);
            assert.equal(assistant.compactRepeatedToolResult(result, provider), result.result);
        });

        it('does not treat different arguments as a repeat for ' + provider, function() {
            const { assistant, result } = setup(provider);
            if (provider === 'anthropic') {
                assistant.messages[1].content[0].input.category = 'other';
            } else {
                assistant.messages[1].tool_calls[0].function.arguments = '{"action":"list","category":"other"}';
            }
            assert.equal(assistant.isRepeatedToolRequest(result, provider), false);
        });
    }

    it('uses stricter structural compaction for other repeated tool results', function() {
        const { assistant, result } = setup('local');
        assistant.messages.filter(m => m.tool_calls).forEach(m => {
            m.tool_calls[0].function.name = 'read_file';
            m.tool_calls[0].function.arguments = '{"path":"example.txt"}';
        });
        result.result = { content: 'x'.repeat(20000) };
        const compacted = assistant.compactRepeatedToolResult(result, 'local');
        assert.ok(JSON.stringify(compacted).length < JSON.stringify(result.result).length);
        assert.equal(compacted._ai_assistant_compacted.inspect_tool_result.tool_use_id, 'repeat');
    });
});

describe('collapsing repeated read-only requests', function() {
    function fixture(provider, completed = 2, name = 'find') {
        const assistant = loadProvidersMixin({ includeExecution: true });
        const value = { files: [{ path: 'example.txt', content: 'x'.repeat(20000) }] };
        const messages = [{ role: 'user', content: 'Find the example.' }];
        function call(id) {
            return provider === 'anthropic'
                ? { role: 'assistant', content: [{ type: 'tool_use', id, name, input: { path: 'plugins', text: 'example' } }] }
                : { role: 'assistant', content: null, tool_calls: [{ id, function: { name, arguments: '{"text":"example","path":"plugins"}' } }] };
        }
        function result(id, output = value) {
            return provider === 'anthropic'
                ? { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: JSON.stringify(output) }] }
                : { role: 'tool', tool_call_id: id, content: JSON.stringify(output) };
        }
        for (let i = 0; i < completed; i++) messages.push(call('call-' + i), result('call-' + i));
        assistant.messages = messages;
        return { assistant, messages, value, call, result };
    }

    for (const provider of ['openai', 'local', 'anthropic']) {
        it('replaces the first result and removes duplicate pairs without changing saved history for ' + provider, function() {
            const { assistant, messages } = fixture(provider);
            const original = JSON.stringify(messages);
            const output = assistant.compactProviderMessagesForRequest(messages, provider);
            const calls = assistant.collectToolCallsById(output, provider);
            assert.deepEqual(Object.keys(calls), ['call-0']);
            assert.equal(output[0].content, 'Find the example.');
            const content = provider === 'anthropic' ? output[2].content[0].content : output[2].content;
            assert.ok(content.length < 5000);
            assert.equal(JSON.parse(content)._ai_assistant_compacted.inspect_tool_result.tool_use_id, 'call-0');
            assert.equal(JSON.stringify(messages), original);
        });

        it('keeps unrelated calls and assistant text in mixed messages for ' + provider, function() {
            const { assistant, messages } = fixture(provider);
            if (provider === 'anthropic') {
                messages[3].content.unshift({ type: 'text', text: 'Checking another file.' });
                messages[3].content.push({ type: 'tool_use', id: 'other', name: 'read_file', input: { path: 'other.txt' } });
                messages[4].content.push({ type: 'tool_result', tool_use_id: 'other', content: '{"content":"other"}' });
            } else {
                messages[3].content = 'Checking another file.';
                messages[3].tool_calls.push({ id: 'other', function: { name: 'read_file', arguments: '{"path":"other.txt"}' } });
                messages.push({ role: 'tool', tool_call_id: 'other', content: '{"content":"other"}' });
            }
            const output = assistant.collapseRepeatedToolRequests(messages, provider);
            assert.deepEqual(Object.keys(assistant.collectToolCallsById(output, provider)), ['call-0', 'other']);
            assert.ok(JSON.stringify(output).includes('Checking another file.'));
        });

        it('reuses results without executing again and warns on the third request for ' + provider, async function() {
            const { assistant, messages, call, result, value } = fixture(provider, 1);
            const warnings = [];
            assistant.addMessage = (...args) => warnings.push(args);
            messages.push(call('call-1'));
            const reused = await assistant.executeSingleTool({ id: 'call-1', name: 'find', arguments: { path: 'plugins', text: 'example' } }, provider);
            assert.equal(reused._reusedToolResult, true);
            assert.deepEqual(JSON.parse(assistant.stringifyResolvedToolResultForProvider(reused, provider)), value);
            assert.equal(warnings.length, 0);
            messages.push(result('call-1'), call('call-2'));
            await assistant.executeSingleTool({ id: 'call-2', name: 'find', arguments: { path: 'plugins', text: 'example' } }, provider);
            await assistant.executeSingleTool({ id: 'call-2', name: 'find', arguments: { path: 'plugins', text: 'example' } }, provider);
            assert.equal(warnings.length, 1);
            assert.match(warnings[0][1], /context window may be too small/);
            messages.splice(messages.length - 1, 0, { role: 'user', content: 'Try again.' });
            assert.equal(assistant.getReusableToolResult({ id: 'call-2', name: 'find', arguments: { path: 'plugins', text: 'example' } }, provider), null);
        });

        it('preserves repeats after a write or changed read result for ' + provider, function() {
            const { assistant, messages, result } = fixture(provider);
            messages[4] = result('call-1', { files: ['changed.txt'] });
            assert.equal(Object.keys(assistant.collectToolCallsById(assistant.collapseRepeatedToolRequests(messages, provider), provider)).length, 2);
            const write = provider === 'anthropic'
                ? { role: 'assistant', content: [{ type: 'tool_use', id: 'write', name: 'write_file', input: { path: 'example.txt', content: 'new' } }] }
                : { role: 'assistant', tool_calls: [{ id: 'write', function: { name: 'write_file', arguments: '{"path":"example.txt","content":"new"}' } }] };
            messages.splice(3, 0, write);
            assert.equal(Object.keys(assistant.collectToolCallsById(assistant.collapseRepeatedToolRequests(messages, provider), provider)).length, 3);
            assert.equal(assistant.getReusableToolResult({ id: 'next', name: 'find', arguments: { path: 'plugins', text: 'example' } }, provider)._previousRequestCount, 1);
        });
    }

    it('never reuses unknown or write-capable tools, and supports read-only extension annotations', function() {
        const assistant = loadProvidersMixin();
        for (const name of ['write_file', 'run_php', 'db_query', 'unknown']) {
            assert.equal(assistant.getReusableToolRequestSignature({ name, arguments: {} }), null);
        }
        assistant.getAllToolDefinitions = () => [{ name: 'custom_search', annotations: { readOnlyHint: true } }];
        assert.ok(assistant.getReusableToolRequestSignature({ name: 'custom_search', arguments: { query: 'example' } }));
    });

    it('retries failed results and does not collapse requests across user turns', function() {
        const { assistant, messages, result } = fixture('local');
        messages[2] = result('call-0', { success: false, error: 'Unavailable' });
        assert.equal(assistant.collapseRepeatedToolRequests(messages, 'local').length, messages.length);
        messages.splice(3, 0, { role: 'user', content: 'Search again.' });
        assert.equal(assistant.collapseRepeatedToolRequests(messages, 'local').length, messages.length);
    });
});

describe('Anthropic message repair', function() {
    it('removes Anthropic thinking blocks from request messages', function() {
        const assistant = Object.assign(loadProvidersMixin(), {
            messages: [
                { role: 'user', content: 'Hello' },
                {
                    role: 'assistant',
                    content: [
                        { type: 'thinking' },
                        { type: 'text', text: 'Hi' },
                        { type: 'redacted_thinking', data: 'opaque' }
                    ],
                    _thinking: 'private reasoning'
                },
                {
                    role: 'assistant',
                    content: [
                        { type: 'thinking' }
                    ]
                },
                { role: 'user', content: 'Continue' }
            ],
            systemPrompt: '',
            updateTokenCount() {},
            autoSaveConversation() {}
        });

        const prepared = assistant.prepareAnthropicMessages();

        assert.equal(JSON.stringify(prepared[1]), JSON.stringify({
            role: 'assistant',
            content: [
                { type: 'text', text: 'Hi' }
            ]
        }));
        assert.equal(prepared.length, 3);
        assert.equal(prepared[2].content, 'Continue');
    });

    it('inserts an unavailable tool_result before later user text when a tool_use was left unresolved', function() {
        const assistant = loadProvidersMixin();
        const repaired = assistant.repairAnthropicMessages([
            { role: 'user', content: 'Please update a file.' },
            {
                role: 'assistant',
                content: [
                    { type: 'tool_use', id: 'toolu_1', name: 'write_file', input: { path: 'demo.txt' } }
                ]
            },
            { role: 'user', content: 'Actually, keep going.' }
        ]);

        assert.equal(repaired.repaired, true);
        assert.equal(repaired.messages.length, 4);
        assert.equal(repaired.messages[2].role, 'user');
        assert.equal(repaired.messages[2].content.length, 1);
        assert.equal(repaired.messages[2].content[0].tool_use_id, 'toolu_1');
        assert.equal(repaired.messages[2].content[0].is_error, true);
        assert.equal(JSON.parse(repaired.messages[2].content[0].content).skipped, undefined);
        assert.equal(repaired.messages[3].content, 'Actually, keep going.');
    });

    it('leaves a valid assistant tool_use followed by matching tool_result unchanged', function() {
        const assistant = loadProvidersMixin();
        const messages = [
            {
                role: 'assistant',
                content: [
                    { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'demo.txt' } }
                ]
            },
            {
                role: 'user',
                content: [
                    { type: 'tool_result', tool_use_id: 'toolu_1', content: '{"ok":true}' }
                ]
            }
        ];

        const repaired = assistant.repairAnthropicMessages(messages);

        assert.equal(repaired.repaired, false);
        assert.equal(JSON.stringify(repaired.messages), JSON.stringify(messages));
    });

    it('removes orphan tool_result blocks that are not immediately after a matching tool_use', function() {
        const assistant = loadProvidersMixin();
        const repaired = assistant.repairAnthropicMessages([
            {
                role: 'user',
                content: [
                    { type: 'tool_result', tool_use_id: 'missing', content: '{"ok":true}' },
                    { type: 'text', text: 'Continue.' }
                ]
            }
        ]);

        assert.equal(repaired.repaired, true);
        assert.equal(JSON.stringify(repaired.messages), JSON.stringify([
            {
                role: 'user',
                content: [
                    { type: 'text', text: 'Continue.' }
                ]
            }
        ]));
    });

    it('repairs a next user message when text appears before the required tool_result', function() {
        const assistant = loadProvidersMixin();
        const repaired = assistant.repairAnthropicMessages([
            {
                role: 'assistant',
                content: [
                    { type: 'tool_use', id: 'toolu_1', name: 'write_file', input: { path: 'demo.txt' } }
                ]
            },
            {
                role: 'user',
                content: [
                    { type: 'text', text: 'Do this too.' },
                    { type: 'tool_result', tool_use_id: 'toolu_1', content: '{"ok":true}' }
                ]
            }
        ]);

        assert.equal(repaired.repaired, true);
        assert.equal(repaired.messages[1].content[0].type, 'tool_result');
        assert.equal(repaired.messages[1].content[0].tool_use_id, 'toolu_1');
        assert.equal(repaired.messages[2].content.length, 1);
        assert.equal(repaired.messages[2].content[0].text, 'Do this too.');
    });

    it('moves a later real tool_result before assistant follow-up content instead of marking it unavailable', function() {
        const assistant = loadProvidersMixin();
        const repaired = assistant.repairAnthropicMessages([
            {
                role: 'assistant',
                content: [
                    { type: 'tool_use', id: 'toolu_1', name: 'ability', input: { action: 'execute' } }
                ]
            },
            { role: 'assistant', content: 'Background set.' },
            {
                role: 'user',
                content: [
                    { type: 'tool_result', tool_use_id: 'toolu_1', content: '{"success":true}' }
                ]
            }
        ]);

        assert.equal(repaired.repaired, true);
        assert.equal(repaired.messages[1].role, 'user');
        assert.equal(repaired.messages[1].content[0].tool_use_id, 'toolu_1');
        assert.equal(repaired.messages[1].content[0].content, '{"success":true}');
        assert.equal(repaired.messages[1].content[0].is_error, undefined);
        assert.equal(repaired.messages[2].role, 'assistant');
        assert.equal(repaired.messages[2].content, 'Background set.');
        assert.equal(repaired.messages.length, 3);
    });

    it('does not send Anthropic requests that end with assistant content', async function() {
        let fetchCalled = false;
        const assistant = Object.assign(loadProvidersMixin({
            fetch() {
                fetchCalled = true;
                throw new Error('fetch should not be called');
            }
        }), {
            messages: [
                { role: 'user', content: 'Set the background.' },
                { role: 'assistant', content: 'Background set.' }
            ],
            systemPrompt: '',
            conversationModel: 'claude-sonnet-4-5',
            abortController: null,
            loadingState: null,
            getModel() {
                return 'claude-sonnet-4-5';
            },
            getApiKey() {
                return 'test-key';
            },
            getProviderEndpoint() {
                return 'https://example.test/anthropic';
            },
            getTools() {
                return [];
            },
            setLoading(value) {
                this.loadingState = value;
            },
            updateTokenCount() {},
            autoSaveConversation() {},
            addMessage() {}
        });

        await assistant.callAnthropic();

        assert.equal(fetchCalled, false);
        assert.equal(assistant.loadingState, false);
    });
});

describe('Unreachable pinned provider fallthrough', function() {
    function createAssistant(overrides) {
        return Object.assign(loadProvidersMixin({
            aiAssistantProviders: {
                source: 'connectors',
                available: {
                    lmstudio: { name: 'LM Studio', type: 'server', browserSupported: true, models: [] },
                    anthropic: { name: 'Anthropic', type: 'cloud', browserSupported: true, serverSideAuth: true, models: [{ id: 'claude-sonnet-4-6' }] }
                }
            }
        }), {
            conversationProvider: 'lmstudio',
            conversationModel: 'local-model',
            messages: [],
            buildSystemPrompt() {},
            setLoading() {},
            hideToolProgress() {},
            isConnectorsMode() { return true; },
            getProviderName(id) { return id; },
            _providerNeedsBrowserStatus(id) { return id === 'lmstudio'; },
            ensureBrowserProviderStatus() { return Promise.resolve(); },
            ensureBrowserProviderStatuses() { return Promise.resolve(); },
            getModel() { return 'claude-sonnet-4-6'; },
            addMessage(role, text) { this.logged.push([role, text]); },
            logged: [],
            callAnthropic() { this.anthropicCalled = true; },
            callLocalLLM() { this.localCalled = true; }
        }, overrides);
    }

    it('continues with the next available provider when the pinned one is unreachable', async function() {
        const assistant = createAssistant({
            _isProviderAvailable(id) { return id === 'anthropic'; },
            getProvider() { return 'anthropic'; }
        });

        await assistant.callLLM();

        assert.equal(assistant.anthropicCalled, true);
        assert.equal(assistant.localCalled, undefined);
        assert.equal(assistant.conversationProvider, 'anthropic');
        assert.equal(assistant.conversationModel, 'claude-sonnet-4-6');
        assert.equal(assistant.logged[0][0], 'system');
    });

    it('reports an error when no other provider is available either', async function() {
        const assistant = createAssistant({
            _isProviderAvailable() { return false; },
            getProvider() { return 'lmstudio'; }
        });

        await assistant.callLLM();

        assert.equal(assistant.anthropicCalled, undefined);
        assert.equal(assistant.localCalled, undefined);
        assert.equal(assistant.conversationProvider, 'lmstudio');
        assert.equal(assistant.logged[0][0], 'error');
    });
});

describe('Pending approval send guard', function() {
    it('does not call a provider while tool approvals are pending', async function() {
        const assistant = Object.assign(loadProvidersMixin(), {
            pendingActions: [{ id: 'toolu_1' }],
            conversationProvider: 'anthropic',
            setLoadingCalled: null,
            modalShown: false,
            providerCalled: false,
            buildSystemPrompt() {},
            setLoading(value) {
                this.setLoadingCalled = value;
            },
            showToolApprovalModal() {
                this.modalShown = true;
            },
            callAnthropic() {
                this.providerCalled = true;
            }
        });

        await assistant.callLLM();

        assert.equal(assistant.providerCalled, false);
        assert.equal(assistant.modalShown, true);
        assert.equal(assistant.setLoadingCalled, false);
    });

    it('does not call a provider while an approval preflight is pending', async function() {
        const assistant = Object.assign(loadProvidersMixin(), {
            pendingActions: [],
            pendingToolChecks: 1,
            conversationProvider: 'anthropic',
            setLoadingCalled: null,
            providerCalled: false,
            buildSystemPrompt() {},
            setLoading(value) {
                this.setLoadingCalled = value;
            },
            callAnthropic() {
                this.providerCalled = true;
            }
        });

        await assistant.callLLM();

        assert.equal(assistant.providerCalled, false);
        assert.equal(assistant.setLoadingCalled, false);
        assert.equal(assistant.pendingToolChecks, 1);
    });
});

describe('Local LLM requests', function() {
    it('does not send a request when no local model is selected', async function() {
        let fetchCalled = false;
        const messages = [];
        const assistant = Object.assign(loadProvidersMixin({
            fetch() {
                fetchCalled = true;
                throw new Error('fetch should not be called');
            }
        }), {
            conversationModel: '',
            getModel() {
                return '';
            },
            getLocalEndpoint() {
                return 'http://localhost:11434';
            },
            addMessage(role, content) {
                messages.push({ role, content });
            },
            setLoading(value) {
                this.loadingState = value;
            }
        });

        await assistant.callLocalLLM();

        assert.equal(fetchCalled, false);
        assert.equal(assistant.loadingState, false);
        assert.equal(messages[0].role, 'error');
        assert.match(messages[0].content, /No local model selected/);
    });

    it('reports output-limit stops, preserves partial answers, and never executes unfinished tools', async function() {
        for (const partial of ['', 'Partial answer']) {
            const errors = [];
            const assistant = Object.assign(loadProvidersMixin({
                fetch: async () => ({ ok: true })
            }), {
                messages: [{ role: 'user', content: 'Assess this comment' }],
                systemPrompt: 'Help', conversationModel: 'test',
                getLocalEndpoint: () => 'http://localhost:1234', getToolsOpenAI: () => [],
                async *readSSEStream() {
                    yield { choices: [{ delta: { reasoning_content: 'Considering the comment' } }] };
                    if (partial) yield { choices: [{ delta: { content: partial } }] };
                    yield { choices: [{ delta: { tool_calls: [{ index: 0, id: 'unfinished',
                        function: { name: 'db_query', arguments: '{"sql":' } }] } }] };
                    // Providers may send finish_reason separately, with no delta.
                    yield { choices: [{ finish_reason: 'length' }] };
                },
                startReply: () => ({ remove() {} }), updateReply() {}, finalizeReply() {},
                startThinking: () => ({}), updateThinking() {}, finalizeThinking() {},
                showToolProgress() {}, hideToolProgress() {},
                updateTokenCount() {}, autoSaveConversation() {},
                addMessage: (role, content) => errors.push(content),
                setLoading(value) { this.loading = value; },
                processToolCalls() { assert.fail('Truncated tools must not execute'); },
                sendQueuedMessagesIfAvailable() { assert.fail('An interrupted response must stop'); }
            });
            await assistant.callLocalLLM();
            assert.equal(assistant.messages[1].content, partial || null);
            assert.equal(assistant.messages[1]._finishReason, 'length');
            assert.equal(assistant.messages[1].tool_calls, undefined);
            assert.equal(assistant.loading, false);
            assert.equal(errors.length, 1);
            assert.match(errors[0], /reached its output limit/);
        }
    });

    it('extracts tagged local model thinking from streamed content', async function() {
        let requestPayload = null;
        const replies = [];
        const thinkingBlocks = [];
        const assistant = Object.assign(loadProvidersMixin({
            fetch(url, options) {
                requestPayload = JSON.parse(options.body);
                return Promise.resolve({ ok: true });
            }
        }), {
            messages: [{ role: 'user', content: 'Hello' }],
            systemPrompt: 'System',
            conversationModel: 'qwen-test',
            abortController: null,
            getModel() {
                return 'fallback-model';
            },
            getLocalEndpoint() {
                return 'http://localhost:11434';
            },
            getToolsOpenAI() {
                return [];
            },
            async *readSSEStream() {
                yield { choices: [{ delta: { content: '<think>Inspect data' } }] };
                yield { choices: [{ delta: { content: ' first</think>Here is the answer.' } }] };
            },
            startReply() {
                const reply = {
                    removed: false,
                    content: '',
                    remove() {
                        this.removed = true;
                    }
                };
                replies.push(reply);
                return reply;
            },
            updateReply(reply, text) {
                reply.content = text;
            },
            finalizeReply(reply) {
                reply.finalized = true;
            },
            startThinking(options) {
                const block = {
                    options,
                    content: '',
                    remove() {
                        this.removed = true;
                    }
                };
                thinkingBlocks.push(block);
                return block;
            },
            updateThinking(block, text) {
                block.content = text;
            },
            finalizeThinking(block, durationMs) {
                block.finalized = true;
                block.durationMs = durationMs;
            },
            updateTokenCount() {},
            autoSaveConversation() {},
            sendQueuedMessagesIfAvailable() {
                return false;
            },
            setLoading(value) {
                this.loadingState = value;
            }
        });

        await assistant.callLocalLLM();

        assert.equal(requestPayload.model, 'qwen-test');
        assert.equal(thinkingBlocks.length, 1);
        assert.equal(thinkingBlocks[0].options.expanded, true);
        assert.equal(thinkingBlocks[0].content, 'Inspect data first');
        assert.equal(thinkingBlocks[0].finalized, true);
        assert.equal(assistant.messages[1].role, 'assistant');
        assert.equal(assistant.messages[1].content, 'Here is the answer.');
        assert.equal(assistant.messages[1]._thinking, 'Inspect data first');
        assert.equal(replies[replies.length - 1].content, 'Here is the answer.');
    });

    it('parses complete and partial reasoning tags without leaking tag fragments', function() {
        const assistant = loadProvidersMixin();

        assert.equal(
            JSON.stringify(assistant.extractReasoningFromContent('<think>Plan</think>Answer')),
            JSON.stringify({ content: 'Answer', thinking: 'Plan', thinkingOpen: false })
        );
        assert.equal(
            JSON.stringify(assistant.extractReasoningFromContent('[THINK]Plan')),
            JSON.stringify({ content: '', thinking: 'Plan', thinkingOpen: true })
        );
        assert.equal(
            JSON.stringify(assistant.extractReasoningFromContent('<|channel>thought\nInspect data\n<channel|>Answer')),
            JSON.stringify({ content: 'Answer', thinking: 'Inspect data', thinkingOpen: false })
        );
        assert.equal(
            JSON.stringify(assistant.extractReasoningFromContent('<|channel>thought\n<channel|>Answer')),
            JSON.stringify({ content: 'Answer', thinking: '', thinkingOpen: false })
        );
        assert.equal(
            JSON.stringify(assistant.extractReasoningFromContent('<|chan')),
            JSON.stringify({ content: '', thinking: '', thinkingOpen: false })
        );
        assert.equal(
            JSON.stringify(assistant.extractReasoningFromContent('<thi')),
            JSON.stringify({ content: '', thinking: '', thinkingOpen: false })
        );
    });
});

describe('provider proxy requests', function() {
    it('sends connector-backed providers through the AJAX proxy with a form JSON body', async function() {
        const calls = [];
        const payload = {
            model: 'claude-test',
            system: 'Check for "recipe" posts.\nUse abilities first.',
            messages: [{ role: 'user', content: 'did any of my friends post a recipe?' }]
        };
        const assistant = loadProvidersMixin({
            aiAssistantProviders: {
                available: {
                    anthropic: {
                        proxySupported: true,
                        serverSideAuth: true
                    }
                }
            },
            aiAssistantConfig: {
                ajaxUrl: 'http://example.test/wp-admin/admin-ajax.php?existing=1',
                nonce: 'nonce value'
            },
            fetch(url, options) {
                calls.push({ url, options });
                return Promise.resolve({ ok: true });
            }
        });
        assistant.isConnectorsMode = function() {
            return true;
        };

        await assistant.fetchLLMProvider(
            'anthropic',
            'https://api.anthropic.com/v1/messages',
            { 'Content-Type': 'application/json' },
            payload
        );

        assert.equal(calls.length, 1);
        assert.equal(
            calls[0].url,
            'http://example.test/wp-admin/admin-ajax.php?existing=1&action=ai_assistant_llm_proxy&_wpnonce=nonce%20value&provider=anthropic'
        );
        assert.equal(calls[0].options.method, 'POST');
        assert.equal(calls[0].options.credentials, 'same-origin');
        assert.equal(calls[0].options.headers, undefined);
        assert.equal(calls[0].options.body.get('body'), JSON.stringify(payload));
    });
});

describe('OpenAI function tool reasoning compatibility', function() {
    for (const proxy of [false, true]) {
        for (const model of ['gpt-6-sol', 'gpt-6-sol-2026-10-01', 'gpt-6-luna']) {
            it(`disables reasoning for ${model} tools through ${proxy ? 'proxy' : 'direct'} transport`, async function() {
                let sent;
                const assistant = loadProvidersMixin({
                    aiAssistantConfig: { ajaxUrl: '/wp-admin/admin-ajax.php', nonce: 'test' },
                    fetch(url, options) {
                        sent = JSON.parse(proxy ? options.body.get('body') : options.body);
                        return Promise.resolve({ ok: true });
                    }
                });
                assistant.shouldProxyProvider = () => proxy;
                const payload = {
                    model,
                    reasoning_effort: 'medium',
                    tools: [{ type: 'function', function: { name: 'test_tool' } }],
                    messages: [{ role: 'user', content: 'hello' }]
                };
                await assistant.fetchLLMProvider('openai', '/v1/chat/completions', {}, payload);
                assert.equal(sent.reasoning_effort, 'none');
                assert.deepEqual(sent.tools, payload.tools);
                assert.deepEqual(sent.messages, payload.messages);
                assert.equal(payload.reasoning_effort, 'medium');
            });
        }
    }

    it('preserves defaults for other models, providers, and requests without function tools', async function() {
        const assistant = loadProvidersMixin({
            fetch(url, options) {
                const sent = JSON.parse(options.body);
                assert.equal(sent.reasoning_effort, undefined);
                return Promise.resolve({ ok: true });
            }
        });
        assistant.shouldProxyProvider = () => false;
        for (const [provider, model, tools] of [
            ['openai', 'gpt-4o', [{ type: 'function' }]],
            ['openai', 'gpt-6-sol', []],
            ['openai', 'gpt-6-sol', undefined],
            ['openai', 'gpt-6-sol', [{ type: 'custom' }]],
            ['local', 'gpt-6-sol', [{ type: 'function' }]]
        ]) {
            await assistant.fetchLLMProvider(provider, '/v1/chat/completions', {}, { model, tools });
        }
    });
});

describe('provider request message sanitization', function() {
    function readFileResult(content, offset) {
        return JSON.stringify({
            path: 'plugins/demo/demo.php',
            content,
            size: 24000,
            modified: '2026-05-31 12:00:00',
            offset,
            returned_bytes: content.length,
            truncated: true,
            next_offset: offset + content.length
        });
    }

    function editFileResult(editsApplied) {
        return JSON.stringify({
            path: 'plugins/demo/demo.php',
            edits_applied: editsApplied,
            edits_failed: editsApplied > 0 ? 0 : 1,
            original_size: 100,
            new_size: editsApplied > 0 ? 120 : 100
        });
    }

    function writeFileResult() {
        return JSON.stringify({
            path: 'plugins/demo/demo.php',
            action: 'updated',
            size: 120,
            previous_size: 100
        });
    }

    it('strips private underscore metadata before sending messages to providers', function() {
        const assistant = loadProvidersMixin();

        const sanitized = assistant.sanitizeMessages([
            { role: 'user', content: 'Hello' },
            {
                role: 'assistant',
                content: 'Hi',
                _ts: 1790000000000,
                _thinking: 'private reasoning text',
                _usage: {
                    source: 'provider',
                    input_tokens: 12,
                    output_tokens: 3
                },
                _subagent_usage: {
                    source: 'provider',
                    input_tokens: 20,
                    output_tokens: 5
                },
                _private: 'kept out of provider payloads'
            }
        ]);

        assert.strictEqual(sanitized.length, 2);
        assert.strictEqual(Object.prototype.hasOwnProperty.call(sanitized[1], '_usage'), false);
        assert.strictEqual(Object.prototype.hasOwnProperty.call(sanitized[1], '_subagent_usage'), false);
        assert.strictEqual(Object.prototype.hasOwnProperty.call(sanitized[1], '_ts'), false);
        assert.strictEqual(Object.prototype.hasOwnProperty.call(sanitized[1], '_thinking'), false);
        assert.strictEqual(Object.prototype.hasOwnProperty.call(sanitized[1], '_private'), false);
    });

    it('adds millisecond epoch timestamps to stored messages', function() {
        const assistant = loadProvidersMixin();
        const message = assistant.createStoredMessage('user', 'Hello');

        assert.strictEqual(message.role, 'user');
        assert.strictEqual(message.content, 'Hello');
        assert.strictEqual(typeof message._ts, 'number');
        assert.ok(message._ts > 0);
    });

    it('compacts oversized tool result content before provider requests', function() {
        const assistant = loadProvidersMixin({
            aiAssistantConfig: {
                maxToolResultChars: 4096,
                maxToolResultStringChars: 1024,
                maxToolResultArrayItems: 5
            }
        });
        const originalContent = 'x'.repeat(12000);

        const content = assistant.stringifyToolResultForProvider({
            path: 'plugins/example/large.php',
            content: originalContent,
            size: originalContent.length
        });
        const parsed = JSON.parse(content);

        assert.ok(content.length < originalContent.length);
        assert.match(parsed.content, /truncated/);
        assert.equal(parsed.path, 'plugins/example/large.php');
        assert.equal(parsed.size, originalContent.length);
    });

    it('preserves every record by sharing the string budget across common large fields', function() {
        const assistant = loadProvidersMixin({ aiAssistantConfig: { maxToolResultChars: 8192 } });
        const original = { records: Array.from({ length: 12 }, (_, index) => ({
            id: index + 1,
            label: 'Record ' + (index + 1),
            payload: 'Start ' + index + ' ' + 'x'.repeat(4000) + ' End ' + index,
            details: 'Other ' + index + ' ' + 'y'.repeat(2000)
        })) };
        const before = JSON.stringify(original);
        const content = assistant.stringifyToolResultForProvider(original, 'openai', undefined, { toolUseId: 'call_records' });
        const parsed = JSON.parse(content);

        assert.deepEqual(parsed.records.map(record => record.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
        assert.ok(content.length <= 8192);
        parsed.records.forEach((record, index) => {
            assert.equal(record.label, 'Record ' + (index + 1));
            assert.ok(record.payload.startsWith('Start ' + index + ' '));
            assert.ok(record.payload.endsWith(' End ' + index));
            assert.match(record.payload, /truncated/);
            assert.match(record.details, /truncated/);
        });
        assert.equal(parsed._ai_assistant_compacted.inspect_tool_result.tool_use_id, 'call_records');
        assert.equal(JSON.stringify(original), before);
    });

    it('falls back to item omission when shared string previews cannot fit', function() {
        const assistant = loadProvidersMixin({ aiAssistantConfig: { maxToolResultChars: 4096 } });
        const original = { records: Array.from({ length: 100 }, (_, index) => ({
            id: index + 1, payload: 'Record ' + index + ' ' + 'x'.repeat(2000)
        })) };
        const parsed = JSON.parse(assistant.stringifyToolResultForProvider(original, 'openai', undefined, { toolUseId: 'call_many' }));

        assert.ok(parsed.records.length < 100);
        assert.ok(parsed.records.some(record => record._omitted_items > 0));
        assert.equal(parsed._ai_assistant_compacted.inspect_tool_result.tool_use_id, 'call_many');
    });

    it('does not truncate a large string field when the whole tool result fits', function() {
        const assistant = loadProvidersMixin({
            aiAssistantConfig: {
                maxToolResultChars: 32768,
                maxToolResultStringChars: 8192,
                maxToolResultArrayItems: 5
            }
        });
        const articleContent = 'Article paragraph. '.repeat(700);

        const content = assistant.stringifyToolResultForProvider({
            ability: 'post-collection/get-article',
            success: true,
            article: {
                id: 3641423,
                title: 'Brad Garlinghouse Peanut Butter memo',
                content: articleContent
            }
        }, 'anthropic', undefined, { toolUseId: 'toolu_article' });
        const parsed = JSON.parse(content);

        assert.strictEqual(parsed._truncated, undefined);
        assert.strictEqual(parsed.article.content, articleContent);
        assert.ok(content.length < 32768);
        assert.ok(articleContent.length > 8192);
    });

    it('preserves compacted result shape and tells the model inspect_tool_result can be repeated', function() {
        const assistant = loadProvidersMixin({
            aiAssistantConfig: {
                maxToolResultChars: 4096,
                maxToolResultStringChars: 1024,
                maxToolResultArrayItems: 5
            }
        });

        const content = assistant.stringifyToolResultForProvider({
            result: {
                sessions: Array.from({ length: 20 }, function(_, index) {
                    return {
                        id: index + 1,
                        description: 'Session details ' + 'x'.repeat(500)
                    };
                })
            }
        }, 'anthropic', undefined, { toolUseId: 'toolu_schedule' });
        const parsed = JSON.parse(content);

        assert.ok(Array.isArray(parsed.result.sessions));
        assert.strictEqual(parsed._truncated, 'use inspect_tool_result with path/search for more');
        assert.strictEqual(parsed.result.sessions[parsed.result.sessions.length - 1]._truncated, 'use inspect_tool_result with path/search for more');
        assert.strictEqual(parsed.result.sessions[parsed.result.sessions.length - 1]._omitted_items, 15);
        assert.deepEqual(parsed.result.sessions[parsed.result.sessions.length - 1]._inspect, {
            item_offset: 5,
            max_items: 5
        });
        assert.strictEqual(parsed._ai_assistant_compacted.inspect_tool_result.tool_use_id, 'toolu_schedule');
        assert.match(parsed._ai_assistant_compacted.inspect_tool_result.instruction, /multiple times with this same tool_use_id/);
        assert.match(parsed._ai_assistant_compacted.inspect_tool_result.instruction, /item_offset\/next_item_offset/);
        assert.match(parsed._ai_assistant_compacted.inspect_tool_result.instruction, /Do not rerun the original broad tool call/);
    });

    it('includes original char size metadata on compacted inspectable tool results', function() {
        const assistant = loadProvidersMixin({
            aiAssistantConfig: {
                maxToolResultChars: 4096,
                maxToolResultStringChars: 1024,
                maxToolResultArrayItems: 5
            }
        });

        const result = {
            sessions: Array.from({ length: 20 }, function(_, index) {
                return {
                    id: index + 1,
                    title: 'Session ä ' + (index + 1),
                    description: 'Details ' + 'x'.repeat(2000)
                };
            })
        };
        const originalJson = assistant.safeJsonStringify(result);
        const content = assistant.stringifyToolResultForProvider(result, 'anthropic', undefined, {
            toolUseId: 'toolu_schedule'
        });
        const parsed = JSON.parse(content);

        assert.strictEqual(parsed.returned_to_llm_truncated, undefined);
        assert.strictEqual(parsed._truncated, 'use inspect_tool_result with path/search for more');
        assert.strictEqual(parsed._ai_assistant_compacted._truncated, 'use inspect_tool_result with path/search for more');
        assert.strictEqual(parsed._ai_assistant_compacted.original_chars, originalJson.length);
        assert.strictEqual(parsed.original_result_bytes, undefined);
    });

    it('preserves exact next inspection on compacted text inspect results', function() {
        const assistant = loadProvidersMixin({
            aiAssistantConfig: {
                maxToolResultChars: 4096,
                maxToolResultStringChars: 400,
                maxToolResultArrayItems: 5
            }
        });

        const nextInspection = {
            tool_use_id: 'toolu_article',
            path: 'article.content',
            offset: 2500,
            max_length: 2500
        };
        const content = assistant.stringifyToolResultForProvider({
            tool_use_id: 'toolu_article',
            tool: 'ability',
            path: 'article.content',
            type: 'string',
            chars: 11938,
            content_format: 'offset_excerpt',
            content: 'x'.repeat(50000),
            truncated: true,
            _truncated: 'This inspect_tool_result response is incomplete. Continue with next_inspection exactly; do not rerun the original broad tool call.',
            next_offset: 2500,
            next_inspection: nextInspection,
            instruction: 'Call inspect_tool_result again with offset to next_offset.'
        }, 'anthropic', undefined, { toolUseId: 'inspect_article' });
        const parsed = JSON.parse(content);

        assert.match(parsed._truncated, /Continue with _ai_assistant_compacted\.inspect_tool_result\.next_inspection exactly/);
        assert.match(parsed._ai_assistant_compacted._truncated, /Continue with _ai_assistant_compacted\.inspect_tool_result\.next_inspection exactly/);
        assert.deepEqual(parsed._ai_assistant_compacted.inspect_tool_result.next_inspection, nextInspection);
        assert.strictEqual(parsed._ai_assistant_compacted.inspect_tool_result.offset, 2500);
        assert.match(parsed._ai_assistant_compacted.inspect_tool_result.instruction, /offset/);
    });

    it('preserves top-level shape in last-resort provider summaries', function() {
        const assistant = loadProvidersMixin();
        const summary = assistant.createProviderValueSummary({
            ability: 'session-planner-for-wordcamps/get-schedule',
            success: true,
            event_url: 'https://europe.wordcamp.org/2026/',
            sessions: Array.from({ length: 20 }, function(_, index) {
                return {
                    id: index + 1,
                    title: 'Session ' + (index + 1),
                    description: 'Details ' + 'x'.repeat(500)
                };
            })
        });

        assert.strictEqual(summary.ability, 'session-planner-for-wordcamps/get-schedule');
        assert.strictEqual(summary.success, true);
        assert.strictEqual(summary.event_url, 'https://europe.wordcamp.org/2026/');
        assert.ok(Array.isArray(summary.sessions));
        assert.deepEqual(JSON.parse(JSON.stringify(summary.sessions)), [{
            _truncated: 'use inspect_tool_result with path/search for more',
            _omitted_items: 20,
            _inspect: {
                item_offset: 0,
                max_items: 5
            }
        }]);
        assert.strictEqual(summary.type, undefined);
        assert.strictEqual(summary.keys, undefined);
    });

    it('keeps an active tool card group while continuing a tool loop', async function() {
        const assistant = loadProvidersMixin();
        let archiveCalls = 0;
        let anthropicCalls = 0;

        Object.assign(assistant, {
            conversationProvider: 'anthropic',
            pendingActions: [],
            pendingToolChecks: 0,
            continuingToolLoop: true,
            buildSystemPrompt() {},
            archiveToolCards() {
                archiveCalls++;
            },
            hideToolProgress() {
                throw new Error('hideToolProgress should not run during tool-loop continuation');
            },
            setLoading() {},
            isConnectorsMode() {
                return false;
            },
            callAnthropic() {
                anthropicCalls++;
            },
            getProvider() {
                return 'anthropic';
            }
        });

        await assistant.callLLM();

        assert.strictEqual(archiveCalls, 0);
        assert.strictEqual(assistant.continuingToolLoop, false);
        assert.strictEqual(anthropicCalls, 1);
    });

    it('splits the active tool card group when assistant text appears', function() {
        const assistant = loadProvidersMixin();
        let archiveCalls = 0;
        const state = assistant.createStreamingResponseState(null);

        Object.assign(assistant, {
            activeToolCardsGroupId: 'tool-group-1',
            archiveToolCards(options) {
                archiveCalls++;
                assert.deepEqual(JSON.parse(JSON.stringify(options)), { removeIncomplete: false });
            },
            ensureStreamingReply() {
                return {};
            },
            updateReply(reply, text) {
                assert.strictEqual(text, 'I found a match.');
            },
            extractReasoningFromContent(text) {
                return { content: text, thinking: '', thinkingOpen: false };
            }
        });

        assistant.appendAssistantContent(state, 'I found a match.');
        assistant.appendAssistantContent(state, '');

        assert.strictEqual(archiveCalls, 1);
        assert.strictEqual(state.toolCardsArchivedBeforeAssistantText, true);
    });

    it('archives tool cards at a normal provider request boundary', async function() {
        const assistant = loadProvidersMixin();
        let archiveCalls = 0;

        Object.assign(assistant, {
            conversationProvider: 'anthropic',
            pendingActions: [],
            pendingToolChecks: 0,
            buildSystemPrompt() {},
            archiveToolCards() {
                archiveCalls++;
            },
            setLoading() {},
            isConnectorsMode() {
                return false;
            },
            callAnthropic() {},
            getProvider() {
                return 'anthropic';
            }
        });

        await assistant.callLLM();

        assert.strictEqual(archiveCalls, 1);
    });

    it('keeps inspected array content in value when an inspect_tool_result response is itself compacted', function() {
        const assistant = loadProvidersMixin({
            aiAssistantConfig: {
                maxToolResultChars: 4096,
                maxToolResultStringChars: 1024,
                maxToolResultArrayItems: 40
            }
        });

        const content = assistant.stringifyToolResultForProvider({
            tool_use_id: 'toolu_schedule',
            tool: 'inspect_tool_result',
            path: 'sessions',
            type: 'array',
            length: 30,
            item_offset: 0,
            item_count: 20,
            items: Array.from({ length: 20 }, function(_, index) {
                return {
                    id: index + 1,
                    title: 'Session ' + (index + 1),
                    speaker: {
                        name: 'Speaker ' + (index + 1),
                        bio: 'Bio ' + 'x'.repeat(1000)
                    },
                    description: 'Description ' + 'y'.repeat(2000)
                };
            }),
            truncated: true,
            next_item_offset: 20,
            instruction: 'More array items are available.'
        }, 'anthropic', undefined, { toolUseId: 'inspect_sessions' });
        const parsed = JSON.parse(content);

        assert.match(parsed._truncated, /Continue with _ai_assistant_compacted\.inspect_tool_result/);
        assert.strictEqual(parsed.path, 'sessions');
        assert.strictEqual(parsed.item_count, 20);
        assert.ok(Array.isArray(parsed.value));
        assert.strictEqual(parsed.value.length, 4);
        assert.strictEqual(parsed.value[0].title, 'Session 1');
        assert.strictEqual(parsed.value[3]._truncated, 'use inspect_tool_result with path/search for more');
        assert.strictEqual(parsed.value[3]._omitted_items, 27);
        assert.deepEqual(parsed.value[3]._inspect, { item_offset: 3, max_items: 3 });
        assert.deepEqual(parsed.next_inspections, [{
            tool_use_id: 'toolu_schedule',
            path: 'sessions',
            item_offset: 20
        }]);
        assert.match(parsed._ai_assistant_compacted.inspect_tool_result.instruction, /cached original result/);
    });

    it('suggests child inspect paths when a compacted inspect_tool_result exposes another object layer', function() {
        const assistant = loadProvidersMixin({
            aiAssistantConfig: {
                maxToolResultChars: 4096,
                maxToolResultStringChars: 1024,
                maxToolResultArrayItems: 40
            }
        });

        const content = assistant.stringifyToolResultForProvider({
            tool_use_id: 'toolu_schedule',
            tool: 'ability',
            path: 'result',
            type: 'object',
            value: {
                sessions: Array.from({ length: 50 }, function(_, index) {
                    return {
                        id: index + 1,
                        title: 'Session ' + (index + 1),
                        description: 'Description ' + 'x'.repeat(2000)
                    };
                }),
                tracks: Array.from({ length: 20 }, function(_, index) {
                    return {
                        id: index + 1,
                        name: 'Track ' + (index + 1)
                    };
                })
            }
        }, 'anthropic', undefined, { toolUseId: 'inspect_result' });
        const parsed = JSON.parse(content);

        assert.match(parsed._truncated, /Continue with _ai_assistant_compacted\.inspect_tool_result/);
        assert.strictEqual(parsed.tool_use_id, 'toolu_schedule');
        assert.strictEqual(parsed.path, 'result');
        assert.deepEqual(parsed.available_paths, ['result.sessions', 'result.tracks']);
        assert.deepEqual(parsed.next_inspections, [
            { tool_use_id: 'toolu_schedule', path: 'result.sessions' },
            { tool_use_id: 'toolu_schedule', path: 'result.tracks' }
        ]);
        assert.strictEqual(parsed.child_shapes.sessions.type, 'array');
        assert.strictEqual(parsed.child_shapes.sessions.length, 50);
        assert.match(parsed.instruction, /not into this inspect response wrapper/);
    });

    it('omits duplicate large strings before truncating tool results', function() {
        const assistant = loadProvidersMixin({
            aiAssistantConfig: {
                maxToolResultChars: 32768,
                maxToolResultStringChars: 8192,
                maxToolResultArrayItems: 5
            }
        });
        const html = '<div>' + 'Vienna '.repeat(4000) + '</div>';

        const content = assistant.stringifyToolResultForProvider({
            ability: 'wordopedia/get-saved-article',
            success: true,
            result: {
                article: {
                    summary: 'Wien is the capital of Austria.',
                    content: html,
                    html: html
                }
            }
        });
        const parsed = JSON.parse(content);

        assert.match(parsed.result.article.content, /truncated|file content truncated/);
        assert.match(parsed.result.article.html, /Duplicate of result.result.article.content omitted/);
        assert.ok(content.length < html.length);
    });

    it('compacts oversized stored tool results without stripping private metadata', function() {
        const assistant = loadProvidersMixin({
            aiAssistantConfig: {
                maxToolResultChars: 4096,
                maxToolResultStringChars: 1024
            }
        });
        const message = {
            role: 'user',
            _ts: 1790000000000,
            content: [
                {
                    type: 'tool_result',
                    tool_use_id: 'toolu_large',
                    content: JSON.stringify({
                        content: 'x'.repeat(50000),
                        size: 50000
                    })
                }
            ]
        };
        const originalLength = message.content[0].content.length;

        const compacted = assistant.compactProviderMessageForStorage(message);
        const parsed = JSON.parse(compacted.content[0].content);

        assert.equal(compacted._ts, 1790000000000);
        assert.ok(compacted.content[0].content.length < originalLength);
        assert.match(parsed.content, /truncated/);
    });

    it('keeps stale small failed Anthropic tool call pairs as useful context', function() {
        const assistant = loadProvidersMixin();
        const messages = [
            { role: 'user', content: 'Try the operation.' },
            {
                role: 'assistant',
                content: [
                    { type: 'tool_use', id: 'toolu_failed', name: 'ability', input: { action: 'execute' } }
                ]
            },
            {
                role: 'user',
                content: [
                    { type: 'tool_result', tool_use_id: 'toolu_failed', content: '{"error":"No article found"}' }
                ]
            },
            { role: 'assistant', content: 'That article was not available.' },
            { role: 'user', content: 'Try something else.' }
        ];

        const compacted = assistant.compactProviderMessagesForRequest(messages, 'anthropic');
        const serialized = JSON.stringify(compacted);

        assert.ok(serialized.includes('toolu_failed'));
        assert.ok(serialized.includes('No article found'));
        assert.equal(compacted[compacted.length - 1].content, 'Try something else.');
    });

    it('drops stale compacted Anthropic tool call pairs from future provider context', function() {
        const assistant = loadProvidersMixin();
        const messages = [
            { role: 'user', content: 'Read this data.' },
            {
                role: 'assistant',
                content: [
                    { type: 'text', text: 'I will inspect it.' },
                    { type: 'tool_use', id: 'toolu_success', name: 'ability', input: { action: 'execute' } }
                ]
            },
            {
                role: 'user',
                content: [
                    { type: 'tool_result', tool_use_id: 'toolu_success', content: '{"_truncated":true,"preview":"large payload"}' }
                ]
            },
            { role: 'assistant', content: 'The data says the value is large payload.' },
            { role: 'user', content: 'Continue.' }
        ];

        const compacted = assistant.compactProviderMessagesForRequest(messages, 'anthropic');
        const serialized = JSON.stringify(compacted);

        assert.ok(!serialized.includes('toolu_success'));
        assert.ok(!serialized.includes('"large payload"'));
        assert.ok(serialized.includes('I will inspect it.'));
        assert.ok(serialized.includes('The data says the value is large payload.'));
    });

    it('keeps recent stale Anthropic read_file chunks as a working set', function() {
        const assistant = loadProvidersMixin();
        const messages = [
            { role: 'user', content: 'Inspect the file.' },
            {
                role: 'assistant',
                content: [
                    { type: 'tool_use', id: 'toolu_old_start', name: 'read_file', input: { path: 'plugins/demo/demo.php', offset: 0, max_length: 8000 } }
                ]
            },
            {
                role: 'user',
                content: [
                    { type: 'tool_result', tool_use_id: 'toolu_old_start', content: readFileResult('old start payload', 0) }
                ]
            },
            {
                role: 'assistant',
                content: [
                    { type: 'text', text: 'I need the next chunk too.' },
                    { type: 'tool_use', id: 'toolu_next', name: 'read_file', input: { path: 'plugins/demo/demo.php', offset: 8000, max_length: 8000 } }
                ]
            },
            {
                role: 'user',
                content: [
                    { type: 'tool_result', tool_use_id: 'toolu_next', content: readFileResult('next chunk payload', 8000) }
                ]
            },
            {
                role: 'assistant',
                content: [
                    { type: 'text', text: 'I will re-check the first chunk.' },
                    { type: 'tool_use', id: 'toolu_new_start', name: 'read_file', input: { path: 'plugins/demo/demo.php', offset: 0, max_length: 8000 } }
                ]
            },
            {
                role: 'user',
                content: [
                    { type: 'tool_result', tool_use_id: 'toolu_new_start', content: readFileResult('new start payload', 0) }
                ]
            },
            { role: 'assistant', content: 'I have both chunks now.' },
            { role: 'user', content: 'Continue.' }
        ];

        const compacted = assistant.compactProviderMessagesForRequest(messages, 'anthropic');
        const serialized = JSON.stringify(compacted);

        assert.ok(serialized.includes('toolu_next'));
        assert.ok(serialized.includes('next chunk payload'));
        assert.ok(serialized.includes('toolu_new_start'));
        assert.ok(serialized.includes('new start payload'));
        assert.ok(!serialized.includes('toolu_old_start'));
        assert.ok(!serialized.includes('old start payload'));
    });

    it('prunes stale Anthropic read_file results after successful same-path edits', function() {
        const assistant = loadProvidersMixin();
        const messages = [
            { role: 'user', content: 'Inspect and edit the file.' },
            {
                role: 'assistant',
                content: [
                    { type: 'tool_use', id: 'toolu_read', name: 'read_file', input: { path: 'plugins/demo/demo.php', max_length: 8000 } }
                ]
            },
            {
                role: 'user',
                content: [
                    { type: 'tool_result', tool_use_id: 'toolu_read', content: readFileResult('old file payload', 0) }
                ]
            },
            {
                role: 'assistant',
                content: [
                    { type: 'tool_use', id: 'toolu_edit', name: 'edit_file', input: { path: 'plugins/demo/demo.php', edits: [{ search: 'old', replace: 'new' }] } }
                ]
            },
            {
                role: 'user',
                content: [
                    { type: 'tool_result', tool_use_id: 'toolu_edit', content: editFileResult(1) }
                ]
            },
            { role: 'assistant', content: 'Updated the file.' },
            { role: 'user', content: 'Continue.' }
        ];

        const compacted = assistant.compactProviderMessagesForRequest(messages, 'anthropic');
        const serialized = JSON.stringify(compacted);

        assert.ok(!serialized.includes('toolu_read'));
        assert.ok(!serialized.includes('old file payload'));
        assert.ok(serialized.includes('toolu_edit'));
        assert.ok(serialized.includes('Updated the file.'));
    });

    it('keeps stale Anthropic read_file results after no-op edits', function() {
        const assistant = loadProvidersMixin();
        const messages = [
            { role: 'user', content: 'Inspect and edit the file.' },
            {
                role: 'assistant',
                content: [
                    { type: 'tool_use', id: 'toolu_read', name: 'read_file', input: { path: 'plugins/demo/demo.php', max_length: 8000 } }
                ]
            },
            {
                role: 'user',
                content: [
                    { type: 'tool_result', tool_use_id: 'toolu_read', content: readFileResult('old file payload', 0) }
                ]
            },
            {
                role: 'assistant',
                content: [
                    { type: 'tool_use', id: 'toolu_edit', name: 'edit_file', input: { path: 'plugins/demo/demo.php', edits: [{ search: 'missing', replace: 'new' }] } }
                ]
            },
            {
                role: 'user',
                content: [
                    { type: 'tool_result', tool_use_id: 'toolu_edit', content: editFileResult(0) }
                ]
            },
            { role: 'assistant', content: 'The edit did not apply.' },
            { role: 'user', content: 'Continue.' }
        ];

        const compacted = assistant.compactProviderMessagesForRequest(messages, 'anthropic');
        const serialized = JSON.stringify(compacted);

        assert.ok(serialized.includes('toolu_read'));
        assert.ok(serialized.includes('old file payload'));
    });

    it('keeps stale skill results so the model does not reload the same skill each turn', function() {
        const assistant = loadProvidersMixin();
        const skillContent = JSON.stringify({
            id: 'wp-app',
            title: 'Create a WordPress App Plugin',
            content: 'Use WpApp for app-like plugins. '.repeat(120) +
                '\n\n[... truncated 1580 chars ...]\n\n' +
                'Use ai_assistant_ability_instructions for follow-up context.'
        });
        const messages = [
            { role: 'user', content: 'Build an app.' },
            {
                role: 'assistant',
                content: [
                    { type: 'tool_use', id: 'toolu_skill', name: 'skill', input: { action: 'get', skill: 'wp-app' } }
                ]
            },
            {
                role: 'user',
                content: [
                    { type: 'tool_result', tool_use_id: 'toolu_skill', content: skillContent }
                ]
            },
            { role: 'assistant', content: 'I will use the wp-app pattern.' },
            { role: 'user', content: 'Continue.' }
        ];

        const compacted = assistant.compactProviderMessagesForRequest(messages, 'anthropic');
        const serialized = JSON.stringify(compacted);

        assert.ok(serialized.includes('toolu_skill'));
        assert.ok(serialized.includes('Create a WordPress App Plugin'));
    });

    it('keeps stale ability discovery results so schemas are not repeatedly requested', function() {
        const assistant = loadProvidersMixin();
        const messages = [
            { role: 'user', content: 'Create an app.' },
            {
                role: 'assistant',
                content: [
                    { type: 'tool_use', id: 'toolu_ability_get', name: 'ability', input: { action: 'get', ability: 'ai/create-wp-app' } }
                ]
            },
            {
                role: 'user',
                content: [
                    { type: 'tool_result', tool_use_id: 'toolu_ability_get', content: '{"id":"ai/create-wp-app","parameters":{"slug":{"type":"string"}}}' }
                ]
            },
            { role: 'assistant', content: 'I have the schema.' },
            { role: 'user', content: 'Continue.' }
        ];

        const compacted = assistant.compactProviderMessagesForRequest(messages, 'anthropic');
        const serialized = JSON.stringify(compacted);

        assert.ok(serialized.includes('toolu_ability_get'));
        assert.ok(serialized.includes('ai/create-wp-app'));
    });

    it('keeps the latest failed Anthropic tool result so the model can react once', function() {
        const assistant = loadProvidersMixin();
        const messages = [
            { role: 'user', content: 'Try the operation.' },
            {
                role: 'assistant',
                content: [
                    { type: 'tool_use', id: 'toolu_current', name: 'ability', input: { action: 'execute' } }
                ]
            },
            {
                role: 'user',
                content: [
                    { type: 'tool_result', tool_use_id: 'toolu_current', is_error: true, content: '{"error":"No article found"}' }
                ]
            }
        ];

        const compacted = assistant.compactProviderMessagesForRequest(messages, 'anthropic');
        const serialized = JSON.stringify(compacted);

        assert.ok(serialized.includes('toolu_current'));
        assert.ok(serialized.includes('No article found'));
    });

    it('keeps the latest successful Anthropic tool result until it has been consumed', function() {
        const assistant = loadProvidersMixin();
        const messages = [
            { role: 'user', content: 'Read this data.' },
            {
                role: 'assistant',
                content: [
                    { type: 'tool_use', id: 'toolu_current_success', name: 'ability', input: { action: 'execute' } }
                ]
            },
            {
                role: 'user',
                content: [
                    { type: 'tool_result', tool_use_id: 'toolu_current_success', content: '{"result":{"value":"fresh payload"}}' }
                ]
            }
        ];

        const compacted = assistant.compactProviderMessagesForRequest(messages, 'anthropic');
        const serialized = JSON.stringify(compacted);

        assert.ok(serialized.includes('toolu_current_success'));
        assert.ok(serialized.includes('fresh payload'));
    });

    it('keeps stale small failed OpenAI tool calls as useful context', function() {
        const assistant = loadProvidersMixin();
        const messages = [
            { role: 'user', content: 'Try the operation.' },
            {
                role: 'assistant',
                content: null,
                tool_calls: [
                    {
                        id: 'call_failed',
                        type: 'function',
                        function: { name: 'ability', arguments: '{"action":"execute"}' }
                    }
                ]
            },
            { role: 'tool', tool_call_id: 'call_failed', content: '{"error":"No article found"}' },
            { role: 'assistant', content: 'That article was not available.' },
            { role: 'user', content: 'Try something else.' }
        ];

        const compacted = assistant.compactProviderMessagesForRequest(messages, 'openai');
        const serialized = JSON.stringify(compacted);

        assert.ok(serialized.includes('call_failed'));
        assert.ok(serialized.includes('No article found'));
        assert.equal(compacted[compacted.length - 1].content, 'Try something else.');
    });

    it('drops stale compacted OpenAI tool calls from future provider context', function() {
        const assistant = loadProvidersMixin();
        const messages = [
            { role: 'user', content: 'Read this data.' },
            {
                role: 'assistant',
                content: 'I will inspect it.',
                tool_calls: [
                    {
                        id: 'call_success',
                        type: 'function',
                        function: { name: 'ability', arguments: '{"action":"execute"}' }
                    }
                ]
            },
            { role: 'tool', tool_call_id: 'call_success', content: '{"_truncated":true,"preview":"large payload"}' },
            { role: 'assistant', content: 'The data says the value is large payload.' },
            { role: 'user', content: 'Continue.' }
        ];

        const compacted = assistant.compactProviderMessagesForRequest(messages, 'openai');
        const serialized = JSON.stringify(compacted);

        assert.ok(!serialized.includes('call_success'));
        assert.ok(!serialized.includes('"large payload"'));
        assert.ok(serialized.includes('I will inspect it.'));
        assert.ok(serialized.includes('The data says the value is large payload.'));
    });

    it('keeps recent stale OpenAI read_file chunks as a working set', function() {
        const assistant = loadProvidersMixin();
        const messages = [
            { role: 'user', content: 'Inspect the file.' },
            {
                role: 'assistant',
                content: null,
                tool_calls: [
                    {
                        id: 'call_old_start',
                        type: 'function',
                        function: { name: 'read_file', arguments: '{"path":"plugins/demo/demo.php","offset":0,"max_length":8000}' }
                    }
                ]
            },
            { role: 'tool', tool_call_id: 'call_old_start', content: readFileResult('old start payload', 0) },
            {
                role: 'assistant',
                content: 'I need the next chunk too.',
                tool_calls: [
                    {
                        id: 'call_next',
                        type: 'function',
                        function: { name: 'read_file', arguments: '{"path":"plugins/demo/demo.php","offset":8000,"max_length":8000}' }
                    }
                ]
            },
            { role: 'tool', tool_call_id: 'call_next', content: readFileResult('next chunk payload', 8000) },
            {
                role: 'assistant',
                content: 'I will re-check the first chunk.',
                tool_calls: [
                    {
                        id: 'call_new_start',
                        type: 'function',
                        function: { name: 'read_file', arguments: '{"path":"plugins/demo/demo.php","offset":0,"max_length":8000}' }
                    }
                ]
            },
            { role: 'tool', tool_call_id: 'call_new_start', content: readFileResult('new start payload', 0) },
            { role: 'assistant', content: 'I have both chunks now.' },
            { role: 'user', content: 'Continue.' }
        ];

        const compacted = assistant.compactProviderMessagesForRequest(messages, 'openai');
        const serialized = JSON.stringify(compacted);

        assert.ok(serialized.includes('call_next'));
        assert.ok(serialized.includes('next chunk payload'));
        assert.ok(serialized.includes('call_new_start'));
        assert.ok(serialized.includes('new start payload'));
        assert.ok(!serialized.includes('call_old_start'));
        assert.ok(!serialized.includes('old start payload'));
    });

    it('prunes stale OpenAI read_file results after successful same-path writes', function() {
        const assistant = loadProvidersMixin();
        const messages = [
            { role: 'user', content: 'Inspect and rewrite the file.' },
            {
                role: 'assistant',
                content: null,
                tool_calls: [
                    {
                        id: 'call_read',
                        type: 'function',
                        function: { name: 'read_file', arguments: '{"path":"plugins/demo/demo.php","max_length":8000}' }
                    }
                ]
            },
            { role: 'tool', tool_call_id: 'call_read', content: readFileResult('old file payload', 0) },
            {
                role: 'assistant',
                content: null,
                tool_calls: [
                    {
                        id: 'call_write',
                        type: 'function',
                        function: { name: 'write_file', arguments: '{"path":"plugins/demo/demo.php","content":"new"}' }
                    }
                ]
            },
            { role: 'tool', tool_call_id: 'call_write', content: writeFileResult() },
            { role: 'assistant', content: 'Updated the file.' },
            { role: 'user', content: 'Continue.' }
        ];

        const compacted = assistant.compactProviderMessagesForRequest(messages, 'openai');
        const serialized = JSON.stringify(compacted);

        assert.ok(!serialized.includes('call_read'));
        assert.ok(!serialized.includes('old file payload'));
        assert.ok(serialized.includes('call_write'));
        assert.ok(serialized.includes('Updated the file.'));
    });

    it('trims oldest request messages when compacted history still exceeds the provider budget', function() {
        const assistant = loadProvidersMixin({
            aiAssistantConfig: {
                maxToolResultChars: 4096,
                maxToolResultStringChars: 1024,
                maxProviderRequestChars: 32768
            }
        });
        assistant.systemPrompt = 'System';

        const messages = [];
        for (let i = 0; i < 30; i++) {
            messages.push({ role: 'user', content: 'message ' + i + ' ' + 'x'.repeat(5000) });
            messages.push({ role: 'assistant', content: 'response ' + i });
        }
        messages.push({ role: 'user', content: 'latest request' });

        const compacted = assistant.compactProviderMessagesForRequest(messages, 'anthropic');

        assert.equal(compacted[0].role, 'user');
        assert.match(compacted[0].content, /Earlier conversation messages were omitted/);
        assert.equal(compacted[compacted.length - 1].content, 'latest request');
        assert.ok(assistant.estimateProviderRequestChars(compacted) <= 32768);
    });

    it('preserves JSON tool results between the text and tool-result limits', function() {
        const assistant = loadProvidersMixin();
        const content = JSON.stringify({
            abilities: [{ id: 'cookbook/search-recipes', description: 'x'.repeat(20000) }],
            count: 1
        });
        for (const provider of ['local', 'openai']) {
            const message = { role: 'tool', tool_call_id: 'list_recipes', content };
            const output = assistant.compactProviderMessageForRequest(message, provider);
            assert.equal(output.content, content);
            assert.equal(JSON.parse(output.content).abilities[0].id, 'cookbook/search-recipes');
            assert.equal(message.content, content);
        }
    });

    it('compacts oversized JSON tool results structurally in normal and recovery requests', function() {
        const assistant = loadProvidersMixin();
        const message = {
            role: 'tool',
            tool_call_id: 'large_result',
            content: JSON.stringify({ result: { content: 'x'.repeat(60000) } })
        };
        for (const mode of [undefined, 'recovery']) {
            const output = assistant.compactProviderMessageForRequest(message, 'local', mode);
            const result = JSON.parse(output.content);
            assert.ok(assistant.isCompactedToolResultValue(result));
            assert.ok(output.content.length <= assistant.getToolResultCompactLimits(mode).maxResultChars);
            assert.ok(message.content.length > output.content.length);
        }
    });

    it('uses stricter compaction limits for provider recovery requests', function() {
        const assistant = loadProvidersMixin({
            aiAssistantConfig: {
                maxToolResultChars: 32768,
                maxToolResultStringChars: 8192,
                maxProviderRequestChars: 65536
            }
        });
        assistant.systemPrompt = 'System';
        const largeResult = JSON.stringify({
            result: {
                article: {
                    content: 'x'.repeat(50000)
                }
            }
        });
        const messages = [
            {
                role: 'assistant',
                content: [
                    { type: 'tool_use', id: 'toolu_large', name: 'ability', input: { action: 'execute' } }
                ]
            },
            {
                role: 'user',
                content: [
                    { type: 'tool_result', tool_use_id: 'toolu_large', content: largeResult }
                ]
            }
        ];

        const normal = assistant.compactProviderMessagesForRequest(messages, 'anthropic');
        const recovery = assistant.compactProviderMessagesForRequest(messages, 'anthropic', 'recovery');
        const normalLength = JSON.stringify(normal).length;
        const recoveryLength = JSON.stringify(recovery).length;
        const normalResult = JSON.parse(normal[1].content[0].content);
        const recoveryResult = JSON.parse(recovery[1].content[0].content);

        assert.ok(recoveryLength < normalLength);
        assert.ok(recoveryResult.result.article.content.length < normalResult.result.article.content.length);
    });
});

describe('provider context recovery', function() {
    function errorResponse(status, message) {
        return {
            ok: false,
            status,
            json() {
                return Promise.resolve({ error: { message } });
            }
        };
    }

    it('classifies provider context and auth errors conservatively', function() {
        const assistant = loadProvidersMixin();

        assert.strictEqual(
            assistant.isProviderContextRecoverableError(
                'anthropic',
                429,
                "This request would exceed your organization's rate limit of 2,000,000 input tokens per minute. Reduce the prompt length."
            ),
            true
        );
        assert.strictEqual(
            assistant.isProviderContextRecoverableError('openai', 400, 'This model has a maximum context length of 128000 tokens.'),
            true
        );
        assert.strictEqual(
            assistant.isProviderContextRecoverableError('openai', 401, 'Incorrect API key provided.'),
            false
        );
    });

    it('retries Anthropic once with stricter local compaction after an input-token rate limit', async function() {
        const payloads = [];
        const assistant = Object.assign(loadProvidersMixin(), {
            messages: [
                {
                    role: 'assistant',
                    content: [
                        { type: 'tool_use', id: 'toolu_large', name: 'ability', input: { action: 'execute' } }
                    ]
                },
                {
                    role: 'user',
                    content: [
                        {
                            type: 'tool_result',
                            tool_use_id: 'toolu_large',
                            content: JSON.stringify({ result: { article: { content: 'x'.repeat(50000) } } })
                        }
                    ]
                }
            ],
            systemPrompt: 'System',
            conversationModel: 'claude-test',
            abortController: null,
            getModel() {
                return 'fallback-model';
            },
            getApiKey() {
                return 'test-key';
            },
            getProviderEndpoint() {
                return 'https://example.test/anthropic';
            },
            getTools() {
                return [];
            },
            fetchLLMProvider(provider, endpoint, headers, requestPayload) {
                payloads.push(requestPayload);
                if (payloads.length === 1) {
                    return Promise.resolve(errorResponse(
                        429,
                        "This request would exceed your organization's rate limit of 2,000,000 input tokens per minute. Reduce the prompt length."
                    ));
                }
                return Promise.resolve({ ok: true });
            },
            async *readSSEStream() {
                yield { type: 'content_block_start', content_block: { type: 'text' } };
                yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Recovered.' } };
                yield { type: 'content_block_stop' };
                yield { type: 'message_delta', delta: { stop_reason: 'end_turn' } };
            },
            startReply() {
                return { remove() {} };
            },
            updateReply() {},
            finalizeReply() {},
            updateTokenCount() {},
            autoSaveConversation() {},
            hideToolProgress() {},
            sendQueuedMessagesIfAvailable() {
                return false;
            },
            setLoading(value) {
                this.loadingState = value;
            },
            addMessage() {}
        });

        await assistant.callAnthropic();

        assert.strictEqual(payloads.length, 2);
        assert.ok(JSON.stringify(payloads[1].messages).length < JSON.stringify(payloads[0].messages).length);
        assert.strictEqual(assistant.messages[assistant.messages.length - 1].content[0].text, 'Recovered.');
        assert.strictEqual(assistant.loadingState, false);
    });
});

describe('provider token usage capture', function() {
    for (const model of ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-sonnet-4-6']) {
        it(`builds ${model} requests without prompt caching by default`, async function() {
            let payload = null;
            const assistant = Object.assign(loadProvidersMixin(), {
                messages: [{ role: 'user', content: 'Hello' }],
                systemPrompt: 'System',
                conversationModel: model,
                abortController: null,
                getModel() {
                    return 'fallback-model';
                },
                getApiKey() {
                    return 'test-key';
                },
                getProviderEndpoint() {
                    return 'https://example.test/v1/messages';
                },
                getTools() {
                    return [{ name: 'ability', input_schema: { type: 'object', properties: {} } }];
                },
                fetchLLMProvider(provider, endpoint, headers, requestPayload) {
                    payload = requestPayload;
                    return Promise.resolve({ ok: true });
                },
                async *readSSEStream() {
                    yield { type: 'content_block_start', content_block: { type: 'text', text: '' } };
                    yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } };
                    yield { type: 'content_block_stop' };
                    yield { type: 'message_stop' };
                },
                startReply() {
                    return { remove() {} };
                },
                updateReply() {},
                finalizeReply() {},
                updateTokenCount() {},
                autoSaveConversation() {},
                processToolCalls() {},
                sendQueuedMessagesIfAvailable() {
                    return false;
                },
                setLoading() {}
            });

            await assistant.callAnthropic();

            assert.strictEqual(payload.model, model);
            assert.strictEqual(payload.tools[0].name, 'ability');
            assert.strictEqual(payload.cache_control, undefined);
        });
    }

    it('enables Anthropic prompt caching when configured', async function() {
        let payload = null;
        let attached = null;
        const assistant = Object.assign(loadProvidersMixin(), {
            messages: [{ role: 'user', content: 'Hello' }],
            systemPrompt: 'System',
            conversationModel: 'claude-test',
            abortController: null,
            getModel() {
                return 'fallback-model';
            },
            getApiKey() {
                return 'test-key';
            },
            getProviderEndpoint() {
                return 'https://example.test/v1/messages';
            },
            isAnthropicPromptCacheEnabled() {
                return true;
            },
            getTools() {
                return [];
            },
            fetchLLMProvider(provider, endpoint, headers, requestPayload) {
                payload = requestPayload;
                return Promise.resolve({ ok: true });
            },
            async *readSSEStream() {
                yield {
                    type: 'message_start',
                    message: {
                        usage: {
                            input_tokens: 4,
                            cache_creation_input_tokens: 10,
                            cache_read_input_tokens: 20,
                            output_tokens: 0
                        }
                    }
                };
                yield { type: 'content_block_start', content_block: { type: 'text', text: '' } };
                yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } };
                yield { type: 'content_block_stop' };
                yield { type: 'message_stop' };
            },
            startReply() {
                return { remove() {} };
            },
            updateReply() {},
            finalizeReply() {},
            updateTokenCount() {},
            autoSaveConversation() {},
            processToolCalls() {},
            sendQueuedMessagesIfAvailable() {
                return false;
            },
            setLoading() {},
            attachTokenUsageToAssistantMessage(message, provider, model, usage) {
                attached = { message, provider, model, usage };
                message._usage = usage;
            }
        });

        await assistant.callAnthropic();

        assert.strictEqual(payload.cache_control.type, 'ephemeral');
        assert.strictEqual(attached.provider, 'anthropic');
        assert.strictEqual(attached.model, 'claude-test');
        assert.strictEqual(attached.usage.cache_creation_input_tokens, 10);
        assert.strictEqual(attached.usage.cache_read_input_tokens, 20);
    });

    it('stores streamed Anthropic thinking as metadata, not request content blocks', async function() {
        let payload = null;
        const thinkingBlocks = [];
        const assistant = Object.assign(loadProvidersMixin(), {
            messages: [{ role: 'user', content: 'Hello' }],
            systemPrompt: 'System',
            conversationModel: 'claude-test',
            abortController: null,
            getModel() {
                return 'fallback-model';
            },
            getApiKey() {
                return 'test-key';
            },
            getProviderEndpoint() {
                return 'https://example.test/v1/messages';
            },
            getTools() {
                return [];
            },
            fetchLLMProvider(provider, endpoint, headers, requestPayload) {
                payload = requestPayload;
                return Promise.resolve({ ok: true });
            },
            async *readSSEStream() {
                yield { type: 'content_block_start', content_block: { type: 'thinking' } };
                yield { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Inspect first' } };
                yield { type: 'content_block_stop' };
                yield { type: 'content_block_start', content_block: { type: 'text', text: '' } };
                yield { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } };
                yield { type: 'content_block_stop' };
                yield { type: 'message_stop' };
            },
            startReply() {
                return { remove() {} };
            },
            updateReply() {},
            finalizeReply() {},
            startThinking(options) {
                const block = { options, content: '', finalized: false };
                thinkingBlocks.push(block);
                return block;
            },
            updateThinking(block, text) {
                block.content = text;
            },
            finalizeThinking(block) {
                block.finalized = true;
            },
            updateTokenCount() {},
            autoSaveConversation() {},
            processToolCalls() {},
            sendQueuedMessagesIfAvailable() {
                return false;
            },
            setLoading() {}
        });

        await assistant.callAnthropic();

        assert.strictEqual(payload.messages[0].content, 'Hello');
        assert.strictEqual(thinkingBlocks[0].content, 'Inspect first');
        assert.strictEqual(thinkingBlocks[0].finalized, true);
        assert.strictEqual(assistant.messages[1]._thinking, 'Inspect first');
        assert.equal(JSON.stringify(assistant.messages[1].content), JSON.stringify([
            { type: 'text', text: 'Hi' }
        ]));
    });

    it('requests and stores OpenAI streaming usage on assistant messages', async function() {
        let payload = null;
        let attached = null;
        const assistant = Object.assign(loadProvidersMixin(), {
            messages: [{ role: 'user', content: 'Hello' }],
            systemPrompt: 'System',
            conversationModel: 'gpt-test',
            conversationId: 123,
            abortController: null,
            getModel() {
                return 'fallback-model';
            },
            getApiKey() {
                return 'test-key';
            },
            getProviderEndpoint() {
                return 'https://example.test/v1/chat/completions';
            },
            getToolsOpenAI() {
                return [];
            },
            fetchLLMProvider(provider, endpoint, headers, requestPayload) {
                payload = requestPayload;
                return Promise.resolve({ ok: true });
            },
            async *readSSEStream() {
                yield { choices: [{ delta: { content: 'Hi' } }] };
                yield {
                    choices: [],
                    usage: {
                        prompt_tokens: 11,
                        completion_tokens: 3,
                        total_tokens: 14
                    }
                };
            },
            startReply() {
                return { remove() {} };
            },
            updateReply() {},
            finalizeReply() {},
            updateTokenCount() {},
            autoSaveConversation() {},
            processToolCalls() {},
            sendQueuedMessagesIfAvailable() {
                return false;
            },
            setLoading() {},
            attachTokenUsageToAssistantMessage(message, provider, model, usage) {
                attached = { message, provider, model, usage };
                message._usage = usage;
            }
        });

        await assistant.callOpenAI();

        assert.strictEqual(payload.stream_options.include_usage, true);
        assert.strictEqual(payload.prompt_cache_key, 'ai-assistant-openai-conversation-123');
        assert.strictEqual(attached.provider, 'openai');
        assert.strictEqual(attached.model, 'gpt-test');
        assert.strictEqual(attached.usage.prompt_tokens, 11);
        assert.strictEqual(attached.usage.completion_tokens, 3);
        assert.strictEqual(attached.usage.total_tokens, 14);
        assert.strictEqual(assistant.messages[1]._usage.prompt_tokens, 11);
    });
});

describe('queued user messages', function() {
    it('queues input instead of starting a second request while loading', function() {
        const input = createInputJQuery('Please do this next.');
        const assistant = Object.assign(loadProvidersMixin({
            jQuery: input.jQueryStub
        }), {
            isLoading: true,
            pendingAttachments: [],
            isUploadingFiles: false,
            queuedMessages: [],
            providerCalled: false,
            canSendToConversation() {
                return true;
            },
            addToDraftHistory(message) {
                this.lastDraftHistoryMessage = message;
            },
            clearDraft() {
                this.draftCleared = true;
            },
            updateSendButton() {},
            updateLoadingStatus() {},
            callLLM() {
                this.providerCalled = true;
            }
        });

        assistant.sendMessage();

        assert.equal(assistant.providerCalled, false);
        assert.equal(assistant.queuedMessages.length, 1);
        assert.equal(assistant.queuedMessages[0].content, 'Please do this next.');
        assert.equal(typeof assistant.queuedMessages[0].queuedAt, 'number');
        assert.equal(input.state.value, '');
        assert.equal(assistant.lastDraftHistoryMessage, 'Please do this next.');
        assert.equal(assistant.draftCleared, true);
    });

    it('appends queued text to the Anthropic tool-result turn before continuing', function() {
        const assistant = Object.assign(loadProvidersMixin(), {
            queuedMessages: [
                { content: 'Also update the heading.' },
                { content: 'Then summarize the change.' }
            ],
            messages: [
                {
                    role: 'user',
                    content: [
                        { type: 'tool_result', tool_use_id: 'toolu_1', content: '{"ok":true}' }
                    ]
                }
            ],
            displayed: [],
            addMessage(role, content) {
                this.displayed.push({ role, content });
            },
            updateSendButton() {},
            updateLoadingStatus() {},
            updateTokenCount() {},
            updateExportButton() {}
        });

        const flushed = assistant.flushQueuedMessages('anthropic', {
            appendToLastToolResultMessage: true
        });

        assert.equal(flushed, true);
        assert.equal(assistant.queuedMessages.length, 0);
        assert.equal(assistant.messages.length, 1);
        assert.equal(typeof assistant.messages[0]._ts, 'number');
        assert.equal(JSON.stringify(assistant.messages[0].content.slice(1)), JSON.stringify([
            { type: 'text', text: 'Also update the heading.' },
            { type: 'text', text: 'Then summarize the change.' }
        ]));
        assert.equal(JSON.stringify(assistant.displayed), JSON.stringify([
            { role: 'user', content: 'Also update the heading.' },
            { role: 'user', content: 'Then summarize the change.' }
        ]));
    });

    it('continues with queued messages instead of stopping after a text-only response', function() {
        let saved = false;
        let called = false;
        const assistant = Object.assign(loadProvidersMixin(), {
            queuedMessages: [{ content: 'Next request.' }],
            messages: [{ role: 'assistant', content: 'Done.' }],
            toolCallRounds: 5,
            addMessage() {},
            updateSendButton() {},
            updateLoadingStatus() {},
            updateTokenCount() {},
            updateExportButton() {},
            autoSaveConversation() {
                saved = true;
            },
            callLLM() {
                called = true;
            }
        });

        const sent = assistant.sendQueuedMessagesIfAvailable('openai');

        assert.equal(sent, true);
        assert.equal(saved, true);
        assert.equal(called, true);
        assert.equal(assistant.toolCallRounds, 0);
        assert.equal(assistant.messages[1].role, 'user');
        assert.equal(assistant.messages[1].content, 'Next request.');
        assert.equal(typeof assistant.messages[1]._ts, 'number');
    });
});

describe('latest provider request JSON', function() {
    for (const proxy of [false, true]) {
        it(`captures the final ${proxy ? 'proxied' : 'direct'} body without headers and survives failure`, async function() {
            let sent;
            const assistant = loadProvidersMixin({
                aiAssistantConfig: { ajaxUrl: '/ajax', nonce: 'private-nonce' },
                fetch: async (url, options) => {
                    sent = proxy ? options.body.get('body') : options.body;
                    throw new Error('Network failure');
                }
            });
            assistant.shouldProxyProvider = () => proxy;
            let saves = 0;
            assistant.saveConversation = () => { saves++; };
            const payload = {
                model: 'gpt-6-sol', stream: true,
                messages: [{ role: 'user', content: 'latest recipe?' }],
                tools: [{ type: 'function', function: { name: 'ability', parameters: {} } }]
            };
            await assert.rejects(assistant.fetchLLMProvider('openai', '/chat', {
                Authorization: 'Bearer private-key'
            }, payload), /Network failure/);
            assert.equal(assistant.lastProviderRequest.json, sent);
            assert.equal(JSON.parse(sent).reasoning_effort, 'none');
            assert.equal(JSON.stringify(JSON.parse(sent).tools[0].function.parameters), '{}');
            assert.equal(assistant.lastProviderRequest.provider, 'openai');
            assert.ok(assistant.lastProviderRequest.timestamp);
            assert.equal(saves, 1);
            assert.doesNotMatch(JSON.stringify(assistant.lastProviderRequest), /private-key|private-nonce/);
            payload.messages[0].content = 'changed';
            assert.equal(JSON.parse(assistant.lastProviderRequest.json).messages[0].content, 'latest recipe?');
            assistant.serializeProviderRequest('local', { model: 'retry', messages: [] });
            assert.equal(JSON.parse(assistant.lastProviderRequest.json).model, 'retry');
            assert.equal(saves, 2);
        });
    }

    it('does not replace the chat snapshot for summary requests', async function() {
        const assistant = loadProvidersMixin({ fetch: async () => ({ ok: true }) });
        assistant.shouldProxyProvider = () => false;
        assistant.serializeProviderRequest('local', { model: 'chat', messages: [] });
        const original = assistant.lastProviderRequest;
        await assistant.fetchLLMProvider('openai', '/chat', {}, { model: 'summary', messages: [] });
        assert.equal(assistant.lastProviderRequest, original);
    });
});

describe('LM Studio thinking override', () => {
    it('only disables thinking for the configured LM Studio endpoint', () => {
        const assistant = loadProvidersMixin();
        assistant.getSetting = key => key === 'lmstudioDisableThinking_http://localhost:1234' ? '1' : '';
        const payload = { model: 'qwen', messages: [] };
        assert.equal(assistant.applyLocalThinkingSetting(payload, false, 'http://localhost:1234/').reasoning_effort, 'none');
        assert.equal(assistant.applyLocalThinkingSetting(payload, false, 'http://localhost:11434'), payload);
        assert.equal(assistant.applyLocalThinkingSetting(payload, true, 'http://localhost:1234'), payload);
        assert.equal(payload.reasoning_effort, undefined);
        assert.equal(payload.think, undefined);
    });

    it('leaves server defaults intact when unchecked or not configured', () => {
        const assistant = loadProvidersMixin();
        const payload = { model: 'qwen' };
        assert.equal(assistant.applyLocalThinkingSetting(payload, false, 'http://localhost:1234'), payload);
        assistant.getSetting = () => '';
        assert.equal(assistant.applyLocalThinkingSetting(payload, false, 'http://localhost:1234'), payload);
    });
});

describe('loaded local context budgets', function() {
    function fixture(models) {
        const assistant = loadProvidersMixin({ aiAssistantProviders: { available: {
            lmstudio: { type: 'server', models }
        } } });
        assistant.conversationProvider = 'lmstudio';
        assistant.conversationModel = 'model';
        assistant.getToolsOpenAI = () => [{ type: 'function', function: { name: 'ability' } }];
        return assistant;
    }

    it('uses loaded capacity rather than model maximum and includes tools and output headroom', function() {
        const assistant = fixture([{ id: 'model', maxContextLength: 262144,
            loadedContexts: [{ id: 'instance', tokens: 8192 }] }]);
        const budget = assistant.getLocalContextBudget();
        assert.equal(budget.contextTokens, 8192);
        assert.equal(budget.outputTokens, 2048);
        assert.equal(budget.requestChars, (8192 - 2048) * 4 - JSON.stringify(assistant.getToolsOpenAI()).length);
        assert.equal(assistant.getProviderRequestCharLimit(), budget.requestChars);
        assert.ok(assistant.getProviderRequestCharLimit('recovery') < budget.requestChars);
        assert.ok(assistant.getToolResultCompactLimits().maxResultChars < budget.requestChars);
        assert.ok(assistant.getToolResultCompactLimits().maxResultChars < 32768);
    });

    it('scales output headroom with loaded capacity and caps it at 8192 tokens', function() {
        for (const [tokens, expected] of [[4096, 1024], [16384, 4096], [32768, 8192], [131072, 8192]]) {
            const assistant = fixture([{ id: 'model', loadedContexts: [{ id: 'instance', tokens }] }]);
            const budget = assistant.getLocalContextBudget();
            assert.equal(budget.outputTokens, expected);
            assert.equal(budget.requestChars, (tokens - expected) * 4 - JSON.stringify(assistant.getToolsOpenAI()).length);
        }
    });

    it('uses the smallest eligible instance unless an instance is explicitly selected', function() {
        const assistant = fixture([{ id: 'model', loadedContexts: [
            { id: 'small', tokens: 4096 }, { id: 'large', tokens: 32768 }
        ] }]);
        assert.equal(assistant.getLocalContextBudget().contextTokens, 4096);
        assistant.conversationModel = 'large';
        assert.equal(assistant.getLocalContextBudget().contextTokens, 32768);
    });

    it('retains defaults when only a theoretical maximum is available', function() {
        const assistant = fixture([{ id: 'model', maxContextLength: 262144, loadedContexts: [] }]);
        assert.equal(assistant.getLocalContextBudget(), null);
        assert.equal(assistant.getProviderRequestCharLimit(), 160 * 1024);
    });

    it('trims older exchanges while preserving the complete current user turn', function() {
        const assistant = fixture([{ id: 'model', loadedContexts: [{ id: 'instance', tokens: 4096 }] }]);
        assistant.systemPrompt = 'system';
        const current = [
            { role: 'user', content: 'current request' },
            { role: 'assistant', content: null, tool_calls: [{ id: 'call', function: { name: 'ability', arguments: '{}' } }] },
            { role: 'tool', tool_call_id: 'call', content: '{}' }
        ];
        const messages = [{ role: 'user', content: 'x'.repeat(20000) }, { role: 'assistant', content: 'old answer' }].concat(current);
        const original = JSON.stringify(messages);
        const result = assistant.trimProviderMessagesToBudget(messages, 'local', assistant.getProviderRequestCharLimit());
        assert.ok(assistant.estimateProviderRequestChars(result) <= assistant.getProviderRequestCharLimit());
        assert.deepEqual(result.slice(-3), current);
        assert.equal(JSON.stringify(messages), original);
    });
});

describe('OpenAI Responses compatibility', function() {
    it('routes newer families while retaining Chat Completions for legacy models', function() {
        const assistant = loadProvidersMixin();
        for (const model of ['gpt-6.1-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6-sol-2026-10-01', 'gpt-5.6-sol']) {
            assert.equal(assistant.usesOpenAIResponses(model), true);
        }
        for (const model of ['gpt-4o', 'gpt-5.4', 'o3', 'local-model']) {
            assert.equal(assistant.usesOpenAIResponses(model), false);
        }
    });

    it('converts saved tool history, images, and schemas without mutating them', function() {
        const assistant = loadProvidersMixin();
        const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque' };
        const call = { id: 'call_1', type: 'function', function: { name: 'ability', arguments: '{}' } };
        assistant.messages = [{ role: 'assistant', content: null, tool_calls: [call], _openaiReasoning: [reasoning] }];
        const payload = {
            model: 'gpt-6.1-sol', stream: true, prompt_cache_key: 'test',
            tools: [{ type: 'function', function: { name: 'ability', parameters: { type: 'object', properties: {} } } }],
            messages: [
                { role: 'system', content: 'Help' },
                { role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,test' } }] },
                { role: 'assistant', content: null, tool_calls: [call] },
                { role: 'tool', tool_call_id: 'call_1', content: '{"ok":true}' }
            ]
        };
        const before = JSON.stringify(payload);
        const result = JSON.parse(JSON.stringify(assistant.buildOpenAIResponsesPayload(payload)));
        assert.equal(result.store, false);
        assert.deepEqual(result.include, ['reasoning.encrypted_content']);
        assert.equal(result.messages, undefined);
        assert.equal(result.tools[0].name, 'ability');
        assert.equal(result.tools[0].strict, false);
        assert.equal(result.input[1].content[1].type, 'input_image');
        assert.deepEqual(result.input[2], reasoning);
        assert.deepEqual(result.input[3], { type: 'function_call', call_id: 'call_1', name: 'ability', arguments: '{}' });
        assert.deepEqual(result.input[4], { type: 'function_call_output', call_id: 'call_1', output: '{"ok":true}' });
        assert.equal(JSON.stringify(payload), before);
        assistant.messages = [];
        assert.equal(assistant.buildOpenAIResponsesPayload(payload).input.some(item => item.type === 'reasoning'), false);
    });

    it('normalizes streaming text, interleaved tool calls, reasoning, and usage', async function() {
        const assistant = loadProvidersMixin();
        assistant.readSSEStream = async function*() {
            yield { type: 'response.output_text.delta', delta: 'Checking.' };
            yield { type: 'response.output_item.added', output_index: 2, item: { type: 'function_call', call_id: 'call_1', name: 'ability' } };
            yield { type: 'response.function_call_arguments.delta', output_index: 2, delta: '{"action":' };
            yield { type: 'response.function_call_arguments.delta', output_index: 2, delta: '"list"}' };
            yield { type: 'response.completed', response: {
                output: [{ type: 'reasoning', encrypted_content: 'opaque' }],
                usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30, output_tokens_details: { reasoning_tokens: 15 } }
            } };
        };
        const chunks = [];
        for await (const chunk of assistant.readOpenAIStream({}, true)) chunks.push(chunk);
        assert.equal(chunks[0].choices[0].delta.content, 'Checking.');
        assert.equal(chunks[1].choices[0].delta.tool_calls[0].id, 'call_1');
        assert.equal(chunks[2].choices[0].delta.tool_calls[0].function.arguments + chunks[3].choices[0].delta.tool_calls[0].function.arguments, '{"action":"list"}');
        const completed = chunks.find(chunk => chunk.usage);
        assert.equal(completed.usage.completion_tokens_details.reasoning_tokens, 15);
        assert.equal(completed._openaiReasoning[0].encrypted_content, 'opaque');
    });

    it('fails incomplete, failed, and truncated streams instead of executing partial tools', async function() {
        for (const event of [
            { type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } },
            { type: 'response.failed', response: { error: { message: 'Provider failed' } } },
            { type: 'error', message: 'Bad request' },
            { type: 'response.output_text.delta', delta: 'Partial' }
        ]) {
            const assistant = loadProvidersMixin();
            assistant.readSSEStream = async function*() { yield event; };
            await assert.rejects(async () => {
                for await (const chunk of assistant.readOpenAIStream({}, true)) {}
            });
        }
    });

    it('leaves Chat Completions streaming unchanged', async function() {
        const assistant = loadProvidersMixin();
        const original = { choices: [{ delta: { content: 'Legacy' } }] };
        assistant.readSSEStream = async function*() { yield original; };
        for await (const chunk of assistant.readOpenAIStream({}, false)) assert.equal(chunk, original);
    });
});

for (const proxy of [false, true]) {
    for (const model of ['gpt-6-sol', 'gpt-6-luna', 'gpt-6-sol-2026-10-01', 'gpt-6.1-sol', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-5.6-sol']) {
        it(`runs ${model} Responses tool rounds over ${proxy ? 'proxy' : 'direct'} transport`, async function() {
            const requests = [];
            const assistant = Object.assign(loadProvidersMixin({
                aiAssistantConfig: { ajaxUrl: '/ajax', nonce: 'test' },
                fetch(url, options) {
                    requests.push({ url, payload: JSON.parse(proxy ? options.body.get('body') : options.body) });
                    return Promise.resolve({ ok: true });
                }
            }), {
                messages: [{ role: 'user', content: 'List abilities' }], systemPrompt: 'Help',
                conversationModel: model, conversationId: 1,
                getModel() { return this.conversationModel; }, getApiKey() { return 'test'; },
                getProviderEndpoint() { return 'https://example.test/v1/chat/completions'; },
                getToolsOpenAI() { return [{ type: 'function', function: { name: 'ability', parameters: { type: 'object' } } }]; },
                shouldProxyProvider() { return proxy; },
                async *readSSEStream() {
                    yield { type: 'response.output_item.added', output_index: 1, item: { type: 'function_call', call_id: 'call_1', name: 'ability' } };
                    yield { type: 'response.function_call_arguments.delta', output_index: 1, delta: '{"action":"list"}' };
                    yield { type: 'response.completed', response: { output: [{ type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque' }] } };
                },
                startReply() { return { remove() {} }; }, updateReply() {}, finalizeReply() {},
                updateTokenCount() {}, autoSaveConversation() {}, showToolProgress() {}, updateToolCardDescription() {},
                processToolCalls(calls) { this.executed = calls; },
                setLoading() {}, addMessage(role, error) { assert.fail(error); }
            });
            await assistant.callOpenAI();
            assert.equal(requests[0].url, proxy ? '/ajax?action=ai_assistant_llm_proxy&_wpnonce=test&provider=openai' : 'https://example.test/v1/responses');
            assert.equal(requests[0].payload.tools[0].name, 'ability');
            assert.equal(requests[0].payload.reasoning_effort, undefined);
            assert.equal(assistant.executed[0].arguments.action, 'list');
            assert.equal(assistant.messages[1]._openaiReasoning[0].encrypted_content, 'opaque');
            assistant.messages.push({ role: 'tool', tool_call_id: 'call_1', content: '{"abilities":[]}' });
            await assistant.callOpenAI();
            const input = requests[1].payload.input;
            const reasoningIndex = input.findIndex(item => item.type === 'reasoning');
            assert.ok(reasoningIndex >= 0);
            assert.equal(input[reasoningIndex + 1].type, 'function_call');
            assert.equal(input[reasoningIndex + 2].type, 'function_call_output');
            assert.equal(assistant.lastProviderRequest.json, JSON.stringify(requests[1].payload));
        });
    }
}

it('uses Responses for new-model summaries and preserves legacy summary requests', async function() {
    for (const model of ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-4o']) {
        const assistant = loadProvidersMixin();
        const responses = model !== 'gpt-4o';
        assistant.getApiKey = () => 'test';
        assistant.getProviderEndpoint = () => 'https://example.test/v1/chat/completions';
        assistant.fetchLLMProvider = async (provider, endpoint, headers, payload) => {
            assert.equal(endpoint.endsWith('/responses'), responses);
            if (responses) {
                assert.equal(payload.input[0].content, 'Summarize');
                assert.equal(payload.store, false);
                assert.equal(payload.max_tokens, undefined);
            } else {
                assert.equal(payload.messages[0].content, 'Summarize');
                assert.equal(payload.max_tokens, 1024);
            }
            return { json: async () => responses
                ? { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Summary' }] }] }
                : { choices: [{ message: { content: 'Summary' } }] } };
        };
        assert.equal(await assistant.callOpenAIForSummary(model, 'Summarize'), 'Summary');
    }
});

describe('slash commands', function() {
    it('filters theme suggestions and includes the site default', function() {
        const assistant = loadProvidersMixin({
            aiAssistantConfig: { assistantThemes: { sidebar: 'Sidebar', 'admin-classic': 'Admin Classic' } }
        });
        assert.deepEqual(Array.from(assistant.getSlashCommandOptions('/th'), option => option.command), ['/theme']);
        assert.deepEqual(Array.from(assistant.getSlashCommandOptions('/theme s'), option => option.command), ['/theme sidebar']);
        assert.deepEqual(Array.from(assistant.getSlashCommandOptions('/theme'), option => option.command), [
            '/theme sidebar', '/theme admin-classic', '/theme default'
        ]);
        assert.equal(assistant.getSlashCommandOptions('/help').length, 0);
        assert.equal(assistant.getSlashCommandOptions('ordinary text').length, 0);
    });

    it('opens the theme popover without calling the model or adding chat messages', async function() {
        const input = createInputJQuery('/theme');
        const assistant = loadProvidersMixin({ jQuery: input.jQueryStub });
        let opened = false;
        assistant.updateSlashCommandMenu = function() { opened = true; };
        assistant.addMessage = function() { assert.fail('Command help belongs in the popover'); };
        assistant.canSendToConversation = function() { assert.fail('Command must not reach the model flow'); };
        await assistant.sendMessage();
        assert.equal(opened, true);
        assert.equal(input.state.value, '/theme ');
    });

    it('saves the conversation before changing the personal theme and reloading', async function() {
        const input = createInputJQuery('/theme sidebar');
        const steps = [];
        input.jQueryStub.ajax = async function(request) {
            steps.push('switch:' + request.data.theme);
            assert.equal(request.data.action, 'ai_assistant_set_user_theme');
            assert.equal(request.data._wpnonce, 'test-nonce');
            return { success: true };
        };
        const contextWindow = { aiAssistant: {}, location: { reload() { steps.push('reload'); } } };
        loadProvidersMixin({
            window: contextWindow,
            jQuery: input.jQueryStub,
            aiAssistantConfig: { assistantThemes: { sidebar: 'Sidebar' }, ajaxUrl: '/ajax', nonce: 'test-nonce' }
        });
        const assistant = contextWindow.aiAssistant;
        assistant.messages = [{ role: 'user', content: 'Keep this conversation' }];
        assistant.saveConversation = function(silent, callback) { steps.push('save'); callback(true); };
        assistant.clearDraft = function() { steps.push('clear'); };
        assistant.addMessage = function(role, message) { assert.fail(message); };
        await assistant.handleSlashCommand('/theme sidebar');
        assert.deepEqual(steps, ['save', 'switch:sidebar', 'clear', 'reload']);
        assert.equal(input.state.value, '');
    });
});

it('retries local context rejection with minimal cached-result references after recovery fails', async function() {
    const requests = [];
    const errors = [];
    const original = { trips: Array.from({ length: 60 }, (_, i) => ({ title: 'Trip ' + i, details: 'x'.repeat(200) })) };
    const assistant = Object.assign(loadProvidersMixin({
        includeExecution: true,
        fetch: async (url, options) => {
            requests.push(JSON.parse(options.body));
            return { ok: false, status: 400, clone() { return this; },
                json: async () => ({ error: { message: 'context length exceeded' } }) };
        }
    }), {
        conversationModel: 'test', systemPrompt: 'Help the user.',
        getLocalEndpoint: () => 'http://localhost:11434',
        getToolsOpenAI: () => [],
        messages: [{ role: 'user', content: 'Find trips' },
            { role: 'assistant', content: null, tool_calls: [{ id: 'trip-result', type: 'function', function: { name: 'ability', arguments: '{}' } }] },
            { role: 'tool', tool_call_id: 'trip-result', content: JSON.stringify(original) }],
        addMessage: (role, content) => errors.push(content), setLoading() {}, hideToolProgress() {}, autoSaveConversation() {}
    });
    assistant.rememberToolResultForInspection({ id: 'trip-result', name: 'ability', result: original });
    const history = JSON.stringify(assistant.messages);
    await assistant.callLocalLLM();
    assert.equal(requests.length, 3);
    const minimal = requests[2].messages.find(message => message.role === 'tool');
    const notice = JSON.parse(minimal.content);
    assert.equal(notice.inspect_tool_result.tool_use_id, 'trip-result');
    assert.ok(minimal.content.length < requests[1].messages.find(message => message.role === 'tool').content.length);
    assert.equal(assistant.toolResultCache['trip-result'].result, original);
    const savedError = assistant.messages[2]._providerErrors;
    assert.match(savedError[0].content, /Context recovery failed/);
    delete assistant.messages[2]._providerErrors;
    assert.equal(JSON.stringify(assistant.messages), history);
    assert.match(errors[0], /Context recovery failed/);
});

it('does not advertise inspection for an evicted result in minimal recovery', function() {
    const assistant = loadProvidersMixin();
    const notice = JSON.parse(assistant.compactExistingToolResultContent('x'.repeat(2000), 'minimal', { toolUseId: 'evicted' }));
    assert.equal(notice.inspect_tool_result, undefined);
    assert.match(notice.instruction, /not available/);
    assert.equal(assistant.compactExistingToolResultContent('{"trips":[]}', 'minimal'), '{"trips":[]}');
});


it('persists provider diagnostics before saving without sending them to the model', function() {
    const assistant = Object.assign(loadProvidersMixin(), {
        messages: [{ role: 'user', content: 'Hello' }],
        addMessage() {},
        autoSaveConversation() {
            this.saved = JSON.parse(JSON.stringify(this.messages));
        }
    });
    assistant.saveProviderError('Local LLM error: context budget exceeded');
    assert.equal(assistant.saved[0]._providerErrors[0].content, 'Local LLM error: context budget exceeded');
    assert.ok(assistant.saved[0]._providerErrors[0].timestamp > 0);
    assert.equal(assistant.conversationDirty, true);
    const request = assistant.sanitizeMessages(assistant.messages);
    assert.equal(request[0]._providerErrors, undefined);
    assert.equal(request[0].content, 'Hello');
    assert.equal(assistant.prepareAnthropicMessages(assistant.messages, { promptOnly: true })[0]._providerErrors, undefined);
});


it('keeps bounded inspection results readable during minimal recovery', function() {
    const assistant = loadProvidersMixin({ includeExecution: true });
    const result = {
        tool_use_id: 'comment-query', tool: 'db_query', path: 'rows',
        type: 'array', items: [{ comment_ID: '94011', comment_content: 'A'.repeat(800) }],
        truncated: false, next_item_offset: null
    };
    assistant.rememberToolResultForInspection({ id: 'inspection', name: 'inspect_tool_result', result });
    const content = JSON.stringify(result);
    const message = { role: 'tool', tool_call_id: 'inspection', content };
    assert.equal(assistant.compactProviderMessageForRequest(message, 'local', 'minimal').content, content);
    const anthropic = { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'inspection', content }] };
    assert.equal(assistant.compactProviderMessageForRequest(anthropic, 'anthropic', 'minimal').content[0].content, content);

    const oversized = JSON.stringify(Object.assign({}, result, { items: ['A'.repeat(10000)] }));
    const notice = JSON.parse(assistant.compactExistingToolResultContent(oversized, 'minimal', { toolUseId: 'inspection' }));
    assert.equal(notice._truncated, true);
    assert.equal(notice.inspect_tool_result.max_length, 512);
});
