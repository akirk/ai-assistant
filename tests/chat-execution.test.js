const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadExecutionMixin(config, options) {
    const aiAssistant = {};
    options = options || {};
    const defaultConfig = {
        destructiveTools: [
            'write_file',
            'edit_file',
            'delete_file',
            'run_php',
            'rest_api',
            'install_plugin',
            'execute_ability',
            'ability'
        ],
        fileEndpointTools: [
            'read_file',
            'find',
            'list_directory',
            'search_files',
            'search_content',
            'write_file',
            'edit_file',
            'delete_file'
        ],
        enabledTools: [
            'read_file',
            'find',
            'list_directory',
            'search_files',
            'search_content',
            'write_file',
            'edit_file',
            'delete_file',
            'execute_ability',
            'rest_api'
        ]
    };
    const resolvedConfig = options.useDefaultConfig === false
        ? (config || {})
        : Object.assign({}, defaultConfig, config || {});
    function jQueryStub() {
        return {
            remove() {},
            hide() {},
            show() {},
            length: 0
        };
    }
    jQueryStub.extend = function(target, source) {
        return Object.assign(target, source);
    };

    const context = {
        window: {
            aiAssistant,
            aiAssistantConfig: resolvedConfig
        },
        aiAssistantConfig: resolvedConfig,
        URLSearchParams,
        jQuery: jQueryStub,
        fetch: options.fetch,
        console
    };

    require('./wp-i18n')(context);
    vm.createContext(context);
    const source = fs.readFileSync(
        path.join(__dirname, '../assets/js/chat-execution.js'),
        'utf8'
    );
    vm.runInContext(source, context);
    return aiAssistant;
}

function createAssistant(overrides) {
    overrides = overrides || {};
    const assistant = loadExecutionMixin(overrides.config || {});
    const realCheckAllToolsResolved = assistant.checkAllToolsResolved.bind(assistant);
    const states = [];
    const useRealCheckAllToolsResolved = !!overrides.useRealCheckAllToolsResolved;
    delete overrides.useRealCheckAllToolsResolved;

    Object.assign(assistant, {
        autoApproveMode: false,
        pendingActions: [],
        pendingToolResults: [],
        pendingToolChecks: 0,
        processedToolIds: {},
        executingToolCount: 0,
        updateToolCardDescription() {},
        getActionDescription(toolName) {
            return toolName;
        },
        setToolCardState(id, state) {
            states.push({ id, state });
        },
        setLoading() {},
        showPendingActionsHeader() {},
        showToolApprovalModal() {},
        checkAllToolsResolved: useRealCheckAllToolsResolved ? realCheckAllToolsResolved : function() {},
        fetchAbilityDetailsForApproval() {
            return Promise.resolve({
                success: true,
                details: {
                    id: 'demo/read',
                    label: 'Demo Read',
                    description: 'Read demo data',
                    readonly: false,
                    destructive: false,
                    approved: false,
                    has_schema: false,
                    parameters: [],
                    raw_schema: ''
                }
            });
        },
        executeSingleTool() {
            throw new Error('Tool should not execute before confirmation');
        },
        _states: states
    }, overrides);

    delete assistant.config;

    return assistant;
}

function flushPromises() {
    return new Promise(resolve => setTimeout(resolve, 0));
}

describe('client ability normalization', function() {
    it('returns a compact discovery index while preserving full get details', function() {
        const assistant = loadExecutionMixin();
        const ability = {
            name: 'cookbook/save-recipe',
            label: 'Save Recipe',
            description: 'Save a recipe. '.repeat(40),
            category: 'cookbook',
            meta: {
                annotations: {
                    readonly: false,
                    destructive: false,
                    instructions: 'Use when saving recipes.'
                }
            },
            input_schema: {
                type: 'object',
                properties: {
                    title: {
                        type: 'string',
                        description: 'Recipe title'
                    },
                    tags: {
                        type: 'array',
                        items: { type: 'string' }
                    }
                },
                required: ['title']
            }
        };
        const api = {
            getAbilities() {
                return [ability];
            }
        };

        const list = assistant.getClientAbilityList(api, 'cookbook');
        const details = assistant.normalizeClientAbilityDetails(ability);

        assert.strictEqual(list.count, 1);
        assert.strictEqual(list.abilities[0].id, 'cookbook/save-recipe');
        assert.equal(list.abilities[0].input_schema, undefined);
        assert.equal(list.abilities[0].has_schema, undefined);
        assert.equal(list.abilities[0].name, undefined);
        assert.ok(list.abilities[0].description.length <= 241);
        assert.ok(list.abilities[0].description.endsWith('…'));
        assert.equal(list.abilities[0].instructions, undefined);
        assert.equal(details.description, ability.description);
        assert.equal(details.instructions, 'Use when saving recipes.');
        assert.deepStrictEqual(JSON.parse(JSON.stringify(details.input_schema)), ability.input_schema);
    });
});

describe('ability discovery across registries', function() {
    for (const name of ['ability', 'list_abilities']) {
        it(`includes PHP-only abilities for ${name}`, async function() {
            const assistant = loadExecutionMixin();
            assistant.getClientAbilitiesApi = async () => ({
                getAbilities: () => [
                    { name: 'travel-app/client-only', category: 'travel-app' },
                    { name: 'travel-app/shared', category: 'travel-app' }
                ]
            });
            assistant.executeServerToolAjax = async () => ({
                success: true,
                result: { abilities: [
                    { id: 'travel-app/list-trips', category: 'travel-app' },
                    { id: 'travel-app/shared', category: 'travel-app' }
                ] }
            });
            const response = await assistant.executeAbilityTool({
                id: 'list', name, arguments: { action: 'list', category: 'travel-app' }
            });
            assert.equal(response.success, true);
            assert.equal(response.result.count, 3);
            assert.equal(response.result.filter, 'travel-app');
            assert.deepEqual(Array.from(response.result.abilities, a => a.id), [
                'travel-app/list-trips', 'travel-app/shared', 'travel-app/client-only'
            ]);
        });
    }

    it('honors disabled server fallback', async function() {
        const assistant = loadExecutionMixin({ clientAbilities: { fallbackToServer: false } });
        assistant.getClientAbilitiesApi = async () => ({ getAbilities: () => [] });
        assistant.executeServerToolAjax = () => { throw new Error('Unexpected server request'); };
        const response = await assistant.executeAbilityTool({ name: 'ability', arguments: { action: 'list' } });
        assert.equal(response.result.count, 0);
    });

    it('preserves server permission failures', async function() {
        const assistant = loadExecutionMixin();
        assistant.getClientAbilitiesApi = async () => ({ getAbilities: () => [] });
        const failure = { success: false, result: { error: 'Tool is not enabled' } };
        assistant.executeServerToolAjax = async () => failure;
        assert.equal(await assistant.executeAbilityTool({ name: 'ability', arguments: { action: 'list' } }), failure);
    });
});

describe('empty ability input transport', function() {
    for (const input of [undefined, {}]) {
        it(`falls back after an invalid-input transport error with ${JSON.stringify(input)}`, async function() {
            const assistant = loadExecutionMixin();
            assistant.getClientAbilitiesApi = async () => ({
                getAbility: () => ({ name: 'cookbook/search-recipes' }),
                executeAbility: async () => { throw { code: 'ability_invalid_input' }; }
            });
            const call = { name: 'ability', arguments: {
                action: 'execute', ability: 'cookbook/search-recipes', arguments: input
            } };
            const expected = { success: true, result: { recipes: [] } };
            assistant.executeServerToolAjax = async actual => {
                assert.equal(actual, call);
                return expected;
            };
            assert.equal(await assistant.executeAbilityTool(call), expected);
        });
    }

    it('does not retry nonempty invalid input', async function() {
        const assistant = loadExecutionMixin();
        assistant.getClientAbilitiesApi = async () => ({
            getAbility: () => ({ name: 'cookbook/search-recipes' }),
            executeAbility: async () => { throw { code: 'ability_invalid_input' }; }
        });
        assistant.executeServerToolAjax = () => { throw new Error('Unexpected retry'); };
        const response = await assistant.executeAbilityTool({ name: 'ability', arguments: {
            action: 'execute', ability: 'cookbook/search-recipes', arguments: { limit: -1 }
        } });
        assert.equal(response.success, false);
        assert.equal(response.result.code, 'ability_invalid_input');
    });
});

describe('configured tool routing', function() {
    it('does not infer destructive tools without localized config', function() {
        const assistant = loadExecutionMixin({}, { useDefaultConfig: false });

        assert.strictEqual(assistant.getDestructiveTools().length, 0);
    });

    it('does not infer file endpoint tools without localized config', function() {
        const assistant = loadExecutionMixin({
            fileToolsUrl: '/file-tools.php',
            fileToolsToken: 'token'
        }, { useDefaultConfig: false });

        assert.strictEqual(assistant.canUseFileToolEndpoint('read_file'), false);
        assert.strictEqual(assistant.canUseFileToolEndpoint('edit_file'), false);
    });

    it('does not route disabled file tools to the direct endpoint', async function() {
        const assistant = loadExecutionMixin({
            fileToolsUrl: '/file-tools.php',
            fileToolsToken: 'token',
            fileEndpointTools: ['read_file', 'write_file'],
            enabledTools: ['read_file']
        }, { useDefaultConfig: false });

        assert.strictEqual(assistant.canUseFileToolEndpoint('read_file'), true);
        assert.strictEqual(assistant.canUseFileToolEndpoint('write_file'), false);

        const result = await assistant.executeFileToolEndpoint({
            id: 'toolu_disabled_write',
            name: 'write_file',
            arguments: { path: 'plugins/example/file.php', content: '<?php' }
        });

        assert.strictEqual(result.success, false);
        assert.match(result.result.error, /File tool is disabled: write_file/);
        assert.match(result.result.instruction, /Tool Permissions/);
    });

    it('aborts streaming when a file mutation target is not writable', async function() {
        let aborted = false;
        const messages = [];
        const states = [];
        const assistant = loadExecutionMixin({
            fileToolsUrl: '/file-tools.php',
            fileToolsToken: 'token',
            fileEndpointTools: ['write_file'],
            enabledTools: ['write_file']
        }, {
            useDefaultConfig: false,
            fetch: async (url, options) => {
                const body = JSON.parse(options.body);
                assert.strictEqual(body.action, 'preflight_file_mutation');
                assert.strictEqual(body.target_tool, 'write_file');
                assert.strictEqual(body.path, 'plugins/example/file.php');
                return {
                async json() {
                    return {
                        success: true,
                        data: {
                            path: 'plugins/example/file.php',
                            exists: true,
                            allowed: false,
                            reason: 'Existing file is not writable.',
                            writable: false,
                            parent_writable: true,
                            permissions: '0644',
                            owner: 1001,
                            group: 1001
                        }
                    };
                }
            };
            }
        });

        assistant.extractPartialJsonString = function(partialJson, key) {
            const match = String(partialJson).match(new RegExp('"' + key + '"\\s*:\\s*"([^"]+)"'));
            return match ? match[1] : '';
        };
        assistant.setToolCardState = function(id, state, details) {
            states.push({ id, state, details });
        };
        assistant.addMessage = function(role, content) {
            messages.push({ role, content });
        };
        assistant.abortController = {
            abort() {
                aborted = true;
            }
        };

        assistant.maybePreflightStreamingFileMutation(
            'toolu_write',
            'write_file',
            '{"path":"plugins/example/file.php","content":"'
        );

        await flushPromises();

        assert.strictEqual(aborted, true);
        assert.strictEqual(states[0].state, 'error');
        assert.match(states[0].details.message, /Existing file is not writable/);
        assert.match(messages[0].content, /Stopped file write before content finished streaming/);
    });
});

describe('inspect_tool_result', function() {
    it('describes inspections without exposing the tool call id', function() {
        const assistant = loadExecutionMixin();

        const description = assistant.getActionDescription('inspect_tool_result', {
            tool_use_id: 'toolu_secret_123',
            path: 'result.article.content',
            search: 'Gemeindebezirke'
        });

        assert.strictEqual(
            description,
            'Inspect cached result: result.article.content around "Gemeindebezirke"'
        );
        assert.doesNotMatch(description, /toolu_secret_123/);
    });

    it('describes inspect result limits for repeated array windows', function() {
        const assistant = loadExecutionMixin();

        const description = assistant.getActionDescription('inspect_tool_result', {
            tool_use_id: 'toolu_secret_123',
            path: 'candidates',
            item_offset: 20,
            max_items: 10
        });

        assert.strictEqual(
            description,
            'Inspect cached result: candidates (items 20-29)'
        );
        assert.doesNotMatch(description, /toolu_secret_123/);
    });

    it('describes inspect search occurrence and line windows', function() {
        const assistant = loadExecutionMixin();

        const description = assistant.getActionDescription('inspect_tool_result', {
            path: 'sessions',
            search: 'Playground',
            occurrence: 3,
            before_lines: 2,
            after_lines: 4
        });

        assert.strictEqual(
            description,
            'Inspect cached result: sessions around "Playground" (match 3, 2 before/4 after)'
        );
    });

    it('inspects page content beyond the returned preview without losing the cached full value', function() {
        const assistant = createAssistant();
        assistant.rememberToolResultForInspection({
            id: 'page_preview',
            name: 'get_page_snippet',
            result: { elements: [{ text: 'Intro', truncated: true }] },
            inspectionResult: { elements: [{ text: 'Intro followed by the full comment.' }] }
        });

        const inspected = assistant.executeInspectToolResult({
            id: 'inspect_page',
            arguments: { tool_use_id: 'page_preview', path: 'elements[0].text', offset: 5, max_length: 100 }
        });
        assert.strictEqual(inspected.success, true);
        assert.strictEqual(inspected.result.content, ' followed by the full comment.');
        assert.strictEqual(inspected.result.truncated, false);
    });

    it('returns a targeted search window from a cached tool result string path', function() {
        const assistant = createAssistant();
        const article = [
            '<h1>Wien</h1>',
            '<p>Intro</p>',
            '<h2>Gemeindebezirke</h2>',
            '<p>Bezirk 1</p>',
            '<p>Bezirk 2</p>',
            '<h2>History</h2>'
        ].join('\n');

        assistant.rememberToolResultForInspection({
            id: 'toolu_article',
            name: 'ability',
            input: { ability: 'wordopedia/get-saved-article' },
            success: true,
            result: {
                result: {
                    article: {
                        content: article
                    }
                }
            }
        });

        const inspected = assistant.executeInspectToolResult({
            id: 'inspect_1',
            arguments: {
                tool_use_id: 'toolu_article',
                path: 'result.article.content',
                search: 'Gemeindebezirke',
                before_lines: 0,
                after_lines: 2
            }
        });

        assert.strictEqual(inspected.success, true);
        assert.strictEqual(inspected.result.match_found, true);
        assert.strictEqual(inspected.result.match_line, 3);
        assert.match(inspected.result.content, /Gemeindebezirke/);
        assert.match(inspected.result.content, /Bezirk 2/);
        assert.doesNotMatch(inspected.result.content, /History/);
    });

    it('uses offset excerpts for long single-line cached string searches', function() {
        const assistant = createAssistant();
        const content = '<p>' + 'alpha<br>'.repeat(800) + 'needle<br>' + 'omega<br>'.repeat(800) + '</p>';

        assistant.rememberToolResultForInspection({
            id: 'toolu_article',
            name: 'ability',
            success: true,
            result: {
                article: {
                    content
                }
            }
        });

        const inspected = assistant.executeInspectToolResult({
            id: 'inspect_long_line',
            arguments: {
                tool_use_id: 'toolu_article',
                path: 'article.content',
                search: 'needle',
                after_lines: 200
            }
        });

        assert.strictEqual(inspected.success, true);
        assert.strictEqual(inspected.result.match_found, true);
        assert.strictEqual(inspected.result.content_format, 'offset_excerpt');
        assert.match(inspected.result.content, /needle/);
        assert.strictEqual(inspected.result.truncated, true);
        assert.strictEqual(inspected.result.next_offset, inspected.result.content_offset + inspected.result.content.length);
        assert.deepEqual(JSON.parse(JSON.stringify(inspected.result.next_inspection)), {
            tool_use_id: 'toolu_article',
            path: 'article.content',
            offset: inspected.result.next_offset,
            max_length: 2500
        });
        assert.deepEqual(JSON.parse(JSON.stringify(inspected.result.next_inspections)), [{
            tool_use_id: 'toolu_article',
            path: 'article.content',
            offset: inspected.result.next_offset,
            max_length: 2500
        }]);
        assert.match(inspected.result._truncated, /Continue with next_inspection exactly/);
        assert.match(inspected.result.instruction, /offset to next_offset/);
        assert.match(inspected.result.instruction, /Do not rerun the original broad tool call/);
    });

    it('returns a structured array item and next occurrence for cached JSON searches', function() {
        const assistant = createAssistant();

        assistant.rememberToolResultForInspection({
            id: 'toolu_schedule',
            name: 'ability',
            success: true,
            result: {
                sessions: [
                    { title: 'Playground overview', description: 'First match ä' },
                    { title: 'Playground workshop', description: 'Second match' }
                ]
            }
        });

        const inspected = assistant.executeInspectToolResult({
            id: 'inspect_search',
            arguments: {
                tool_use_id: 'toolu_schedule',
                path: 'sessions',
                search: 'Playground'
            }
        });

        assert.strictEqual(inspected.success, true);
        assert.strictEqual(inspected.result.match_found, true);
        assert.strictEqual(inspected.result.type, 'array');
        assert.strictEqual(inspected.result.length, 2);
        assert.strictEqual(inspected.result.item_index, 0);
        assert.deepEqual(inspected.result.item, { title: 'Playground overview', description: 'First match ä' });
        assert.strictEqual(inspected.result.returned_bytes, undefined);
        assert.strictEqual(inspected.result.more_matches_available, true);
        assert.strictEqual(inspected.result.next_occurrence, 2);
        assert.deepEqual(JSON.parse(JSON.stringify(inspected.result.next_inspection)), {
            tool_use_id: 'toolu_schedule',
            path: 'sessions',
            search: 'Playground',
            occurrence: 2
        });
        assert.deepEqual(JSON.parse(JSON.stringify(inspected.result.next_inspections)), [{
            tool_use_id: 'toolu_schedule',
            path: 'sessions',
            search: 'Playground',
            occurrence: 2
        }]);
        assert.match(inspected.result.instruction, /Do not rerun the original broad tool call/);
    });

    it('returns offset chunks from cached string values', function() {
        const assistant = createAssistant();

        assistant.rememberToolResultForInspection({
            id: 'toolu_text',
            name: 'ability',
            success: true,
            result: {
                text: 'abcdefghijklmnopqrstuvwxyz'
            }
        });

        const inspected = assistant.executeInspectToolResult({
            id: 'inspect_chunk',
            arguments: {
                tool_use_id: 'toolu_text',
                path: 'text',
                offset: 2,
                max_length: 5
            }
        });

        assert.strictEqual(inspected.success, true);
        assert.strictEqual(inspected.result.content, 'cdefg');
        assert.strictEqual(inspected.result.truncated, true);
        assert.strictEqual(inspected.result.next_offset, 7);
    });

    it('uses raw inspect results for live tool-card display', function() {
        const assistant = createAssistant();
        const output = {
            tool_use_id: 'toolu_schedule',
            path: 'sessions',
            type: 'json',
            search: 'Playground',
            content: 'Playground details',
            instruction: 'Provider-only compaction should not replace this.'
        };

        const display = assistant.getResolvedToolResultForProviderDisplay({
            id: 'inspect_1',
            name: 'inspect_tool_result',
            success: true,
            result: output
        }, 'anthropic');

        assert.strictEqual(display, output);
    });

    it('tells the model how to continue truncated array inspections', function() {
        const assistant = createAssistant();

        assistant.rememberToolResultForInspection({
            id: 'toolu_array',
            name: 'ability',
            success: true,
            result: {
                sessions: [
                    { id: 1 },
                    { id: 2 },
                    { id: 3 }
                ]
            }
        });

        const inspected = assistant.executeInspectToolResult({
            id: 'inspect_array',
            arguments: {
                tool_use_id: 'toolu_array',
                path: 'sessions',
                max_items: 2
            }
        });

        assert.strictEqual(inspected.success, true);
        assert.strictEqual(inspected.result.item_count, 2);
        assert.strictEqual(inspected.result.truncated, true);
        assert.strictEqual(inspected.result.next_item_offset, 2);
        assert.match(inspected.result.instruction, /same tool_use_id and path/);
        assert.match(inspected.result.instruction, /item_offset to next_item_offset/);
    });

    it('evicts old cached tool results by configured limit', function() {
        const assistant = createAssistant({
            getToolResultCacheLimit() {
                return 1;
            }
        });

        assistant.rememberToolResultForInspection({
            id: 'old_tool',
            name: 'ability',
            result: { value: 'old' },
            success: true
        });
        assistant.rememberToolResultForInspection({
            id: 'new_tool',
            name: 'ability',
            result: { value: 'new' },
            success: true
        });

        const inspected = assistant.executeInspectToolResult({
            id: 'inspect_old',
            arguments: { tool_use_id: 'old_tool' }
        });

        assert.strictEqual(inspected.success, false);
        assert.match(inspected.result.error, /no longer available/);
        assert.strictEqual(inspected.result.available_tool_use_ids.length, 1);
        assert.strictEqual(inspected.result.available_tool_use_ids[0], 'new_tool');
    });

    it('evicts cached read_file results after successful same-path edits', function() {
        const assistant = createAssistant();

        assistant.rememberToolResultForInspection({
            id: 'toolu_read',
            name: 'read_file',
            input: { path: 'plugins/demo/demo.php' },
            result: { path: 'plugins/demo/demo.php', content: 'old file payload' },
            success: true
        });

        assistant.invalidateReadFileInspectionCacheForPaths(
            assistant.getSuccessfulFileMutationPaths([
                {
                    id: 'toolu_edit',
                    name: 'edit_file',
                    input: { path: 'plugins/demo/demo.php' },
                    result: { path: 'plugins/demo/demo.php', edits_applied: 1 },
                    success: true
                }
            ])
        );

        const inspected = assistant.executeInspectToolResult({
            id: 'inspect_read',
            arguments: { tool_use_id: 'toolu_read' }
        });

        assert.strictEqual(inspected.success, false);
        assert.match(inspected.result.error, /no longer available/);
        assert.strictEqual(assistant.toolResultCacheOrder.length, 0);
    });

    it('keeps cached read_file results after no-op edits', function() {
        const assistant = createAssistant();

        assistant.rememberToolResultForInspection({
            id: 'toolu_read',
            name: 'read_file',
            input: { path: 'plugins/demo/demo.php' },
            result: { path: 'plugins/demo/demo.php', content: 'old file payload' },
            success: true
        });

        assistant.invalidateReadFileInspectionCacheForPaths(
            assistant.getSuccessfulFileMutationPaths([
                {
                    id: 'toolu_edit',
                    name: 'edit_file',
                    input: { path: 'plugins/demo/demo.php' },
                    result: { path: 'plugins/demo/demo.php', edits_applied: 0 },
                    success: true
                }
            ])
        );

        const inspected = assistant.executeInspectToolResult({
            id: 'inspect_read',
            arguments: { tool_use_id: 'toolu_read', path: 'content' }
        });

        assert.strictEqual(inspected.success, true);
        assert.strictEqual(inspected.result.content, 'old file payload');
    });
});

describe('processToolCallImmediate', function() {
    it('requires confirmation before executing abilities', async function() {
        const assistant = createAssistant();

        assistant.processToolCallImmediate(
            'tool-1',
            'ability',
            { action: 'execute', ability: 'demo/read' },
            'anthropic'
        );

        await flushPromises();

        assert.deepStrictEqual(assistant._states, [
            { id: 'tool-1', state: 'checking' },
            { id: 'tool-1', state: 'pending' }
        ]);
        assert.strictEqual(assistant.pendingActions.length, 1);
        assert.strictEqual(assistant.pendingActions[0].tool, 'ability');
        assert.deepStrictEqual(assistant.pendingActions[0].arguments, {
            action: 'execute',
            ability: 'demo/read'
        });
    });

    it('still executes read-only ability discovery immediately', function() {
        let executed = false;
        const assistant = createAssistant({
            executeSingleTool() {
                executed = true;
                return Promise.resolve({
                    id: 'tool-2',
                    name: 'ability',
                    input: { action: 'list' },
                    result: { abilities: [] },
                    success: true
                });
            },
            checkAllToolsResolved() {}
        });

        assistant.processToolCallImmediate('tool-2', 'ability', { action: 'list' }, 'anthropic');

        assert.strictEqual(executed, true);
        assert.deepStrictEqual(assistant._states[0], { id: 'tool-2', state: 'executing' });
        assert.strictEqual(assistant.pendingActions.length, 0);
    });

    it('executes readonly abilities without confirmation', function() {
        let executed = false;
        const assistant = createAssistant({
            config: {
                enabledTools: ['execute_ability'],
                readonlyAbilities: ['demo/read']
            },
            executeSingleTool() {
                executed = true;
                return Promise.resolve({
                    id: 'tool-3',
                    name: 'ability',
                    input: { action: 'execute', ability: 'demo/read' },
                    result: { ok: true },
                    success: true
                });
            },
            checkAllToolsResolved() {}
        });

        assistant.processToolCallImmediate(
            'tool-3',
            'ability',
            { action: 'execute', ability: 'demo/read' },
            'anthropic'
        );

        assert.strictEqual(executed, true);
        assert.deepStrictEqual(assistant._states[0], { id: 'tool-3', state: 'executing' });
        assert.strictEqual(assistant.pendingActions.length, 0);
    });

    it('executes abilities immediately when all abilities are auto-approved', function() {
        let executed = false;
        const assistant = createAssistant({
            config: {
                autoApprovedAbilities: '*'
            },
            executeSingleTool(toolCall) {
                executed = true;
                return Promise.resolve({
                    id: toolCall.id,
                    name: toolCall.name,
                    input: toolCall.arguments,
                    result: { ok: true },
                    success: true
                });
            },
            checkAllToolsResolved() {}
        });

        assistant.processToolCallImmediate(
            'tool-auto-all',
            'ability',
            { action: 'execute', ability: 'demo/new-runtime-ability' },
            'anthropic'
        );

        assert.strictEqual(executed, true);
        assert.deepStrictEqual(assistant._states[0], { id: 'tool-auto-all', state: 'executing' });
        assert.strictEqual(assistant.pendingActions.length, 0);
    });

    it('requires confirmation before executing legacy ability calls', async function() {
        const assistant = createAssistant();

        assistant.processToolCallImmediate(
            'tool-4',
            'execute_ability',
            { ability: 'demo/write' },
            'anthropic'
        );

        await flushPromises();

        assert.deepStrictEqual(assistant._states, [
            { id: 'tool-4', state: 'checking' },
            { id: 'tool-4', state: 'pending' }
        ]);
        assert.strictEqual(assistant.pendingActions.length, 1);
        assert.strictEqual(assistant.pendingActions[0].tool, 'execute_ability');
    });

    it('does not auto-execute readonly abilities when execute_ability is disabled', async function() {
        const assistant = createAssistant({
            config: {
                enabledTools: ['list_abilities', 'get_ability'],
                readonlyAbilities: ['demo/read']
            }
        });

        assistant.processToolCallImmediate(
            'tool-5',
            'ability',
            { action: 'execute', ability: 'demo/read' },
            'anthropic'
        );

        await flushPromises();

        assert.deepStrictEqual(assistant._states, [
            { id: 'tool-5', state: 'checking' },
            { id: 'tool-5', state: 'pending' }
        ]);
        assert.strictEqual(assistant.pendingActions.length, 1);
    });

    it('denies missing abilities without asking for approval', async function() {
        const assistant = createAssistant({
            fetchAbilityDetailsForApproval() {
                return Promise.resolve({
                    success: false,
                    code: 'ability_not_found',
                    message: 'Ability not found: demo/missing'
                });
            }
        });

        assistant.processToolCallImmediate(
            'tool-6',
            'ability',
            { action: 'execute', ability: 'demo/missing' },
            'anthropic'
        );

        await flushPromises();

        assert.deepStrictEqual(assistant._states, [
            { id: 'tool-6', state: 'checking' },
            { id: 'tool-6', state: 'error' }
        ]);
        assert.strictEqual(assistant.pendingActions.length, 0);
        assert.strictEqual(assistant.pendingToolResults.length, 1);
        assert.strictEqual(assistant.pendingToolResults[0].result.code, 'ability_not_found');
    });

    it('does not resume the model while ability approval preflight is still pending', async function() {
        let resolvePreflight;
        let handled = false;
        const assistant = createAssistant({
            useRealCheckAllToolsResolved: true,
            streamComplete: true,
            fetchAbilityDetailsForApproval() {
                return new Promise(resolve => {
                    resolvePreflight = resolve;
                });
            },
            handleToolResults() {
                handled = true;
            }
        });

        assistant.processToolCallImmediate(
            'tool-7',
            'ability',
            { action: 'execute', ability: 'demo/write' },
            'anthropic'
        );

        assert.strictEqual(assistant.pendingToolChecks, 1);

        assistant.checkAllToolsResolved();

        assert.strictEqual(handled, false);

        resolvePreflight({
            success: true,
            details: {
                id: 'demo/write',
                label: 'Demo Write',
                description: 'Write demo data',
                readonly: false,
                destructive: true,
                approved: false,
                has_schema: false,
                parameters: []
            }
        });
        await flushPromises();

        assert.strictEqual(assistant.pendingToolChecks, 0);
        assert.strictEqual(assistant.pendingActions.length, 1);
        assert.strictEqual(handled, false);
    });

    it('rejects multiple immediate pick_image calls in one response', async function() {
        const executed = [];
        const assistant = createAssistant({
            executeSingleTool(toolCall) {
                executed.push(toolCall.id);
                return Promise.resolve({
                    id: toolCall.id,
                    name: toolCall.name,
                    input: toolCall.arguments,
                    result: { ok: true },
                    success: true
                });
            }
        });

        assistant.processToolCallImmediate('pick-1', 'pick_image', { query: 'mountains' }, 'openai');
        assistant.processToolCallImmediate('pick-2', 'pick_image', { query: 'forest' }, 'openai');

        await flushPromises();

        assert.deepStrictEqual(executed, ['pick-1']);
        assert.strictEqual(assistant.pendingToolResults.length, 2);
        assert.strictEqual(assistant.pendingToolResults[0].success, false);
        assert.strictEqual(assistant.pendingToolResults[0].result.code, 'multiple_pick_image_calls');
    });
});

describe('processToolCalls', function() {
    it('executes only the first pick_image call in a tool batch', function() {
        let executed = null;
        const assistant = createAssistant({
            executeTools(toolCalls) {
                executed = toolCalls;
            }
        });

        assistant.processToolCalls([
            { id: 'pick-1', name: 'pick_image', arguments: { query: 'mountains' } },
            { id: 'pick-2', name: 'pick_image', arguments: { query: 'forest' } }
        ], 'openai');

        assert.strictEqual(executed.length, 1);
        assert.strictEqual(executed[0].id, 'pick-1');
        assert.strictEqual(assistant.pendingToolResults.length, 1);
        assert.strictEqual(assistant.pendingToolResults[0].id, 'pick-2');
        assert.strictEqual(assistant.pendingToolResults[0].result.code, 'multiple_pick_image_calls');
    });
});

describe('auto-approved pending actions', function() {
    it('approves all pending actions with the same ability when Always approve is clicked', async function() {
        const executed = [];
        const handled = [];
        const assistant = createAssistant({
            pendingActions: [
                {
                    id: 'tool-1',
                    tool: 'ability',
                    arguments: {
                        action: 'execute',
                        ability: 'demo/write',
                        arguments: { slug: 'one' }
                    },
                    provider: 'anthropic'
                },
                {
                    id: 'tool-2',
                    tool: 'ability',
                    arguments: {
                        action: 'execute',
                        ability: 'demo/write',
                        arguments: { slug: 'two' }
                    },
                    provider: 'anthropic'
                },
                {
                    id: 'tool-3',
                    tool: 'ability',
                    arguments: {
                        action: 'execute',
                        ability: 'demo/other',
                        arguments: { slug: 'three' }
                    },
                    provider: 'anthropic'
                }
            ],
            executeSingleTool(action) {
                executed.push(action.id);
                return Promise.resolve({
                    id: action.id,
                    name: action.tool,
                    input: action.arguments,
                    result: { ok: true },
                    success: true
                });
            },
            handleToolResults(results, provider) {
                handled.push({ results, provider });
            },
            notifyToolCallCallbacks() {}
        });

        assistant.confirmMatchingAutoApprovedActions('tool-1');

        await flushPromises();
        await flushPromises();

        assert.deepStrictEqual(executed.sort(), ['tool-1', 'tool-2']);
        assert.deepStrictEqual(assistant.pendingActions.map(action => action.id), ['tool-3']);
        assert.strictEqual(assistant.executingToolCount, 0);
        assert.strictEqual(handled.length, 1);
        assert.strictEqual(handled[0].provider, 'anthropic');
        assert.deepStrictEqual(Array.from(handled[0].results, result => result.id).sort(), ['tool-1', 'tool-2']);
    });

    it('executes an ability after preflight if it became auto-approved while the check was pending', async function() {
        const config = { autoApprovedAbilities: [] };
        let resolvePreflight;
        const executed = [];
        const assistant = createAssistant({
            config,
            streamComplete: true,
            fetchAbilityDetailsForApproval() {
                return new Promise(resolve => {
                    resolvePreflight = resolve;
                });
            },
            executeSingleTool(action) {
                executed.push(action.id);
                return Promise.resolve({
                    id: action.id,
                    name: action.tool,
                    input: action.arguments,
                    result: { ok: true },
                    success: true
                });
            },
            handleToolResults(results) {
                this._handledResults = results;
            },
            notifyToolCallCallbacks() {}
        });

        assistant.processToolCallImmediate(
            'tool-4',
            'ability',
            { action: 'execute', ability: 'demo/write' },
            'anthropic'
        );

        config.autoApprovedAbilities.push('demo/write');
        resolvePreflight({
            success: true,
            details: {
                id: 'demo/write',
                label: 'Demo Write',
                description: 'Write demo data',
                readonly: false,
                destructive: true,
                approved: true,
                has_schema: false,
                parameters: []
            }
        });

        await flushPromises();
        await flushPromises();

        assert.deepStrictEqual(executed, ['tool-4']);
        assert.strictEqual(assistant.pendingActions.length, 0);
        assert.strictEqual(assistant.executingToolCount, 0);
        assert.strictEqual(assistant._handledResults.length, 1);
        assert.strictEqual(assistant._handledResults[0].id, 'tool-4');
    });
});

describe('tool call callbacks', function() {
    it('notifies subscribers only after the tool result is stored and saved', function() {
        const events = [];
        const assistant = createAssistant({
            streamComplete: true,
            pendingToolResults: [],
            messages: [],
            deduplicateFileReads() {},
            updateTokenCount() {},
            autoSaveConversation() {
                events.push('save:' + assistant.messages.length);
            },
            notifyToolCallCallbacks(result, provider) {
                events.push('notify:' + result.name + ':' + provider + ':' + assistant.messages.length);
            },
            callLLM() {
                events.push('llm');
            }
        });

        assistant.handleToolResults([
            {
                id: 'toolu_1',
                name: 'ability',
                input: { action: 'execute', ability: 'memex/save-note' },
                result: { ok: true },
                success: true
            }
        ], 'anthropic');

        assert.deepStrictEqual(events, [
            'save:1',
            'notify:ability:anthropic:1',
            'llm'
        ]);
        assert.strictEqual(assistant.messages[0].content[0].tool_use_id, 'toolu_1');
    });

    it('does not notify subscribers before all tool results are stored', async function() {
        let notified = 0;
        let handled = 0;
        const assistant = createAssistant({
            executeSingleTool(toolCall) {
                return Promise.resolve({
                    id: toolCall.id,
                    name: toolCall.name,
                    input: toolCall.arguments,
                    result: { ok: true },
                    success: true
                });
            },
            notifyToolCallCallbacks() {
                notified++;
            },
            handleToolResults() {
                handled++;
            }
        });

        assistant.executeTools([
            {
                id: 'tool-1',
                name: 'ability',
                arguments: {
                    action: 'execute',
                    ability: 'my-apps/set-background-color'
                }
            }
        ], 'anthropic');

        await new Promise(resolve => setTimeout(resolve, 0));

        assert.strictEqual(handled, 1);
        assert.strictEqual(notified, 0);
    });
});

describe('queued message handoff', function() {
    it('flushes queued messages after tool results before resuming the model', function() {
        let flushed = false;
        let called = false;
        const assistant = createAssistant({
            streamComplete: true,
            pendingToolResults: [],
            messages: [],
            toolCallRounds: 4,
            deduplicateFileReads() {},
            flushQueuedMessages(provider, options) {
                flushed = true;
                assert.strictEqual(provider, 'anthropic');
                assert.strictEqual(options.appendToLastToolResultMessage, true);
                return true;
            },
            updateTokenCount() {},
            autoSaveConversation() {},
            callLLM() {
                called = true;
            }
        });

        assistant.handleToolResults([
            {
                id: 'toolu_1',
                name: 'read_file',
                input: { path: 'demo.txt' },
                result: { content: 'Demo' },
                success: true
            }
        ], 'anthropic');

        assert.strictEqual(flushed, true);
        assert.strictEqual(called, true);
        assert.strictEqual(assistant.toolCallRounds, 0);
        assert.strictEqual(assistant.messages[0].role, 'user');
        assert.strictEqual(assistant.messages[0].content[0].tool_use_id, 'toolu_1');
    });
});

describe('navigation suggestions', function() {
    it('uses the navigate tool URL without adding a reopen hash', function() {
        const assistant = createAssistant();

        const content = assistant.getNavigationSuggestionContent({
            url: 'http://example.test/wp-admin/edit.php?post_type=page',
            link_text: 'Pages'
        });

        assert.strictEqual(
            content,
            'You can open [Pages](http://example.test/wp-admin/edit.php?post_type=page).'
        );
    });
});

describe('tool call round limits', function() {
    function createRoundLimitAssistant(overrides) {
        overrides = overrides || {};
        let calls = 0;
        const assistant = createAssistant(Object.assign({
            streamComplete: true,
            pendingToolResults: [],
            messages: [],
            deduplicateFileReads() {},
            flushQueuedMessages() {
                return false;
            },
            updateTokenCount() {},
            autoSaveConversation() {},
            callLLM() {
                calls++;
            }
        }, overrides));
        assistant._getCallCount = function() {
            return calls;
        };
        return assistant;
    }

    it('does not stop at the old 10-round limit', function() {
        const assistant = createRoundLimitAssistant({
            toolCallRounds: 9
        });

        assistant.handleToolResults([
            {
                id: 'toolu_1',
                name: 'read_file',
                input: { path: 'demo.txt' },
                result: { content: 'Demo' },
                success: true
            }
        ], 'anthropic');

        assert.strictEqual(assistant.toolCallRounds, 10);
        assert.strictEqual(assistant.usesCodingToolWorkflow, true);
        assert.strictEqual(assistant.messages.length, 1);
        assert.strictEqual(assistant._getCallCount(), 1);
    });

    it('stops at the configured default round limit', function() {
        const assistant = createRoundLimitAssistant({
            config: {
                toolRoundLimits: {
                    default: 2,
                    coding: 10,
                    consecutiveFailures: 3
                }
            },
            toolCallRounds: 1
        });

        assistant.handleToolResults([
            {
                id: 'toolu_1',
                name: 'ability',
                input: { action: 'list' },
                result: { abilities: [] },
                success: true
            }
        ], 'anthropic');

        assert.strictEqual(assistant.toolCallRounds, 0);
        assert.strictEqual(assistant.messages.length, 2);
        assert.match(assistant.messages[1].content, /current tool call round limit of 2 rounds/);
        assert.strictEqual(assistant._getCallCount(), 1);
    });

    it('uses the larger coding limit after file or app-building tool rounds', function() {
        const assistant = createRoundLimitAssistant({
            config: {
                toolRoundLimits: {
                    default: 2,
                    coding: 4,
                    consecutiveFailures: 3
                }
            },
            toolCallRounds: 1
        });

        assistant.handleToolResults([
            {
                id: 'toolu_1',
                name: 'ability',
                input: { action: 'execute', ability: 'ai/create-wp-app' },
                result: { plugin_slug: 'weekly-schedule' },
                success: true
            }
        ], 'anthropic');

        assert.strictEqual(assistant.toolCallRounds, 2);
        assert.strictEqual(assistant.usesCodingToolWorkflow, true);
        assert.strictEqual(assistant.messages.length, 1);

        assistant.handleToolResults([
            {
                id: 'toolu_2',
                name: 'ability',
                input: { action: 'get', ability: 'ai/create-wp-app' },
                result: { id: 'ai/create-wp-app' },
                success: true
            }
        ], 'anthropic');

        assert.strictEqual(assistant.toolCallRounds, 3);
        assert.strictEqual(assistant.messages.length, 2);

        assistant.handleToolResults([
            {
                id: 'toolu_3',
                name: 'ability',
                input: { action: 'list' },
                result: { abilities: [] },
                success: true
            }
        ], 'anthropic');

        assert.strictEqual(assistant.toolCallRounds, 0);
        assert.strictEqual(assistant.messages.length, 4);
        assert.match(assistant.messages[3].content, /current tool call round limit of 4 rounds/);
    });

    it('stops quickly after consecutive failed tool rounds', function() {
        const assistant = createRoundLimitAssistant({
            config: {
                toolRoundLimits: {
                    default: 25,
                    coding: 50,
                    consecutiveFailures: 2
                }
            },
            consecutiveFailedToolRounds: 1
        });

        assistant.handleToolResults([
            {
                id: 'toolu_1',
                name: 'edit_file',
                input: { path: 'plugins/demo/demo.php' },
                result: { error: 'Malformed edits' },
                success: false
            }
        ], 'anthropic');

        assert.strictEqual(assistant.toolCallRounds, 0);
        assert.strictEqual(assistant.consecutiveFailedToolRounds, 0);
        assert.strictEqual(assistant.messages.length, 2);
        assert.match(assistant.messages[1].content, /failed for 2 consecutive rounds/);
    });
});

describe('activation wpok verification', function() {
    it('passes through activated plugin results when wpok succeeds', async function() {
        const assistant = createAssistant({
            verifyWpok() {
                return Promise.resolve(true);
            },
            emergencyDeactivateActivatedPlugin() {
                throw new Error('Should not deactivate when wpok succeeds');
            }
        });

        const results = await assistant.verifyActivatedPluginResults([
            {
                id: 'tool-1',
                name: 'install_plugin',
                input: { slug: 'akismet', activate: true },
                result: {
                    status: 'installed_and_activated',
                    plugin_file: 'akismet/akismet.php',
                    active: true
                },
                success: true
            }
        ]);

        assert.strictEqual(results[0].success, true);
        assert.strictEqual(results[0].result.status, 'installed_and_activated');
    });

    it('returns a failed recovered result when activation breaks WordPress', async function() {
        const assistant = createAssistant({
            verifyWpok() {
                return Promise.resolve(false);
            },
            emergencyDeactivateActivatedPlugin(candidate) {
                assert.strictEqual(candidate.plugin_slug, 'school-timetable');
                return Promise.resolve({
                    action: 'emergency_guarded',
                    plugin_file: 'school-timetable/school-timetable.php',
                    guarded_path: 'plugins/school-timetable/school-timetable.php'
                });
            }
        });

        const results = await assistant.verifyActivatedPluginResults([
            {
                id: 'tool-2',
                name: 'ability',
                input: {
                    action: 'execute',
                    ability: 'ai/create-wp-app'
                },
                result: {
                    result: {
                        plugin_slug: 'school-timetable',
                        activated: true
                    }
                },
                success: true
            }
        ]);

        assert.strictEqual(results[0].success, false);
        assert.match(results[0].result.error, /automatically emergency-disabled/);
        assert.strictEqual(results[0].result.recovery.action, 'emergency_guarded');
    });

    it('extracts activated plugin candidates from install_plugin and create-wp-app results', function() {
        const assistant = createAssistant();

        const installCandidate = assistant.getActivatedPluginCandidate({
            name: 'install_plugin',
            input: { slug: 'akismet', activate: true },
            result: {
                status: 'activated',
                plugin_file: 'akismet/akismet.php'
            },
            success: true
        });
        assert.strictEqual(installCandidate.plugin_slug, 'akismet');
        assert.strictEqual(installCandidate.plugin_file, 'akismet/akismet.php');

        const appCandidate = assistant.getActivatedPluginCandidate({
            name: 'ability',
            input: {
                action: 'execute',
                ability: 'ai/create-wp-app'
            },
            result: {
                result: {
                    plugin_slug: 'school-timetable',
                    activated: true
                }
            },
            success: true
        });
        assert.strictEqual(appCandidate.plugin_slug, 'school-timetable');
        assert.strictEqual(appCandidate.plugin_file, '');
    });
});

describe('plugin change recovery candidates', function() {
    it('normalizes a trailing invoke tag from edit_file edits before execution', async function() {
        let observedArgs = null;
        const assistant = createAssistant({
            autoApproveMode: true,
            executeSingleTool(toolCall) {
                observedArgs = toolCall.arguments;
                return Promise.resolve({
                    id: toolCall.id,
                    name: toolCall.name,
                    input: toolCall.arguments,
                    result: { path: 'plugins/test-plugin/test-plugin.php' },
                    success: true
                });
            },
            verifyPluginFileMutationResults(results) {
                return Promise.resolve(results);
            },
            checkAllToolsResolved() {}
        });

        assistant.processToolCallImmediate('tool-edit', 'edit_file', {
            path: 'plugins/test-plugin/test-plugin.php',
            edits: '[{"search":"Test Plugin","replace":"Modified Plugin"}]\n</invoke>',
            reason: 'Test edit'
        }, 'anthropic');

        await flushPromises();

        assert.deepStrictEqual(JSON.parse(JSON.stringify(observedArgs.edits)), [
            {
                search: 'Test Plugin',
                replace: 'Modified Plugin'
            }
        ]);
    });

    it('leaves non-invoke malformed edit_file edits untouched', function() {
        const assistant = createAssistant();
        const edits = '[{"search":"Test Plugin","replace":"Modified Plugin"}]\n<parameter name="reason">bad';

        const normalized = assistant.normalizeToolArguments('edit_file', {
            path: 'plugins/test-plugin/test-plugin.php',
            edits: edits
        });

        assert.strictEqual(normalized.edits, edits);
    });

    it('records plugin file mutations as deferred recovery candidates', function() {
        const assistant = createAssistant();

        assistant.rememberPluginRecoveryCandidateFromFileResult({
            name: 'edit_file',
            success: true,
            result: {
                path: 'plugins/school-timetable/src/App.php'
            }
        });

        assert.strictEqual(assistant.pendingPluginRecoveryCandidate.plugin_slug, 'school-timetable');
        assert.strictEqual(assistant.pendingPluginRecoveryCandidate.changed_path, 'plugins/school-timetable/src/App.php');
    });

    it('does not record ai-assistant plugin mutations as recovery candidates', function() {
        const assistant = createAssistant();

        assistant.rememberPluginRecoveryCandidateFromFileResult({
            name: 'edit_file',
            success: true,
            result: {
                path: 'plugins/ai-assistant/includes/class-settings.php'
            }
        });

        assert.strictEqual(assistant.pendingPluginRecoveryCandidate, undefined);
    });

    it('clears deferred candidates when wpok succeeds at a boundary', async function() {
        const assistant = createAssistant({
            verifyWpok() {
                return Promise.resolve(true);
            }
        });

        assistant.pendingPluginRecoveryCandidate = {
            plugin_slug: 'school-timetable',
            plugin_file: '',
            changed_path: 'plugins/school-timetable/src/App.php'
        };

        const result = await assistant.verifyPendingPluginRecoveryCandidate();

        assert.strictEqual(result, null);
        assert.strictEqual(assistant.pendingPluginRecoveryCandidate, null);
    });

    it('emergency-disables deferred candidates when wpok fails at a boundary', async function() {
        const assistant = createAssistant({
            verifyWpok() {
                return Promise.resolve(false);
            },
            emergencyDeactivateActivatedPlugin(candidate) {
                assert.strictEqual(candidate.plugin_slug, 'school-timetable');
                return Promise.resolve({
                    action: 'emergency_guarded',
                    plugin_file: 'school-timetable/school-timetable.php',
                    guarded_path: 'plugins/school-timetable/school-timetable.php'
                });
            }
        });

        assistant.pendingPluginRecoveryCandidate = {
            plugin_slug: 'school-timetable',
            plugin_file: '',
            changed_path: 'plugins/school-timetable/src/App.php'
        };

        const recovery = await assistant.verifyPendingPluginRecoveryCandidate();

        assert.strictEqual(recovery.guarded_path, 'plugins/school-timetable/school-timetable.php');
        assert.strictEqual(recovery.changed_path, 'plugins/school-timetable/src/App.php');
        assert.strictEqual(assistant.pendingPluginRecoveryCandidate, null);
    });

    it('returns recovery as the boundary tool result instead of running that tool', async function() {
        let executed = false;
        const assistant = createAssistant({
            verifyWpok() {
                return Promise.resolve(false);
            },
            emergencyDeactivateActivatedPlugin(candidate) {
                assert.strictEqual(candidate.plugin_slug, 'school-timetable');
                return Promise.resolve({
                    action: 'emergency_guarded',
                    plugin_file: 'school-timetable/school-timetable.php',
                    guarded_path: 'plugins/school-timetable/school-timetable.php'
                });
            },
            executeSingleTool() {
                executed = true;
                return Promise.resolve({
                    id: 'tool-run',
                    name: 'run_php',
                    input: { code: 'return true;' },
                    result: { result: true },
                    success: true
                });
            },
            handleToolResults(results) {
                this._handledResults = (this.pendingToolResults || []).concat(results);
            },
            notifyToolCallCallbacks() {}
        });

        assistant.pendingPluginRecoveryCandidate = {
            plugin_slug: 'school-timetable',
            plugin_file: '',
            changed_path: 'plugins/school-timetable/src/App.php'
        };

        assistant.executeTools([
            {
                id: 'tool-run',
                name: 'run_php',
                arguments: { code: 'return true;' }
            }
        ], 'anthropic');

        await flushPromises();
        await flushPromises();

        assert.strictEqual(executed, false);
        assert.strictEqual(assistant._handledResults[0].success, false);
        assert.strictEqual(assistant._handledResults[0].name, 'run_php');
        assert.strictEqual(assistant._handledResults[0].result.recovery.action, 'emergency_guarded');
        assert.strictEqual(assistant._handledResults[0].result.skipped, true);
    });

    it('runs the boundary tool when later edits have restored wpok', async function() {
        let executed = false;
        const assistant = createAssistant({
            verifyWpok() {
                return Promise.resolve(true);
            },
            emergencyDeactivateActivatedPlugin() {
                throw new Error('Should not emergency-disable when wpok succeeds');
            },
            executeSingleTool() {
                executed = true;
                return Promise.resolve({
                    id: 'tool-run',
                    name: 'run_php',
                    input: { code: 'return true;' },
                    result: { result: true },
                    success: true
                });
            },
            handleToolResults(results) {
                this._handledResults = (this.pendingToolResults || []).concat(results);
            },
            notifyToolCallCallbacks() {}
        });

        assistant.pendingPluginRecoveryCandidate = {
            plugin_slug: 'school-timetable',
            plugin_file: '',
            changed_path: 'plugins/school-timetable/src/App.php'
        };

        assistant.executeTools([
            {
                id: 'tool-run',
                name: 'run_php',
                arguments: { code: 'return true;' }
            }
        ], 'anthropic');

        await flushPromises();
        await flushPromises();

        assert.strictEqual(executed, true);
        assert.strictEqual(assistant._handledResults[0].success, true);
        assert.strictEqual(assistant.pendingPluginRecoveryCandidate, null);
    });

    it('emergency-disables immediately when a streamed plugin file edit breaks WordPress', async function() {
        let resolveHandled;
        const handledPromise = new Promise(resolve => {
            resolveHandled = resolve;
        });
        const assistant = createAssistant({
            autoApproveMode: true,
            streamComplete: true,
            useRealCheckAllToolsResolved: true,
            verifyWpok() {
                return Promise.resolve(false);
            },
            emergencyDeactivateActivatedPlugin(candidate) {
                assert.strictEqual(candidate.plugin_slug, 'school-timetable');
                return Promise.resolve({
                    action: 'emergency_guarded',
                    plugin_file: 'school-timetable/school-timetable.php',
                    guarded_path: 'plugins/school-timetable/school-timetable.php'
                });
            },
            executeSingleTool(toolCall) {
                return Promise.resolve({
                    id: toolCall.id,
                    name: toolCall.name,
                    input: toolCall.arguments,
                    result: {
                        path: 'plugins/school-timetable/src/App.php',
                        edits_applied: 1
                    },
                    success: true
                });
            },
            handleToolResults(results) {
                this._handledResults = (this.pendingToolResults || []).concat(results);
                resolveHandled(this._handledResults);
            },
            notifyToolCallCallbacks() {}
        });

        assistant.processToolCallImmediate('tool-edit', 'edit_file', {
            path: 'plugins/school-timetable/src/App.php',
            edits: [
                {
                    search: 'old',
                    replace: 'new'
                }
            ],
            reason: 'Test edit'
        }, 'anthropic');

        const handledResults = await Promise.race([
            handledPromise,
            new Promise((resolve, reject) => setTimeout(function() {
                reject(new Error('handleToolResults was not called'));
            }, 100))
        ]);

        assert.strictEqual(handledResults[0].success, false);
        assert.match(handledResults[0].result.error, /automatically emergency-disabled/);
        assert.strictEqual(handledResults[0].result.recovery.action, 'emergency_guarded');
        assert.strictEqual(assistant.pendingPluginRecoveryCandidate, null);
    });

    it('treats WordPress-backed tools as recovery boundaries', function() {
        const assistant = createAssistant({
            config: {
                fileToolsUrl: '/file-tools.php',
                fileToolsToken: 'token'
            }
        });

        assert.strictEqual(assistant.isWordPressBackedToolCall({ name: 'run_php' }), true);
        assert.strictEqual(assistant.isWordPressBackedToolCall({ name: 'ability' }), true);
        assert.strictEqual(assistant.isWordPressBackedToolCall({ name: 'edit_file' }), false);
        assert.strictEqual(assistant.isWordPressBackedToolCall({ name: 'get_page_snippet' }), false);
    });
});

describe('page snippet compatibility', function() {
    it('routes current and saved legacy page calls to browser extraction', async function() {
        const assistant = loadExecutionMixin();
        const calls = [];
        assistant.executeGetPageHtml = function(call) {
            calls.push(call.name);
            return Promise.resolve({ id: call.id, name: call.name, success: true });
        };
        for (const name of ['get_page_snippet', 'get_page_html']) {
            const result = await assistant.executeSingleTool({ id: name, name, arguments: { selector: '#content' } });
            assert.equal(result.name, name);
            assert.equal(assistant.isWordPressBackedToolCall({ name }), false);
            assert.equal(assistant.getActionDescription(name, { selector: '#content' }), 'Get page snippet: #content');
        }
        assert.deepEqual(calls, ['get_page_snippet', 'get_page_html']);
    });
});

describe('file tool descriptions', function() {
    it('includes read_file chunk parameters in the visible description', function() {
        const assistant = loadExecutionMixin();

        assert.strictEqual(
            assistant.getActionDescription('read_file', {
                path: 'plugins/demo/demo.php',
                offset: 65536,
                max_length: 8192
            }),
            'Read: plugins/demo/demo.php (offset 65536, max 8192 bytes)'
        );
    });

    it('includes read_file search window parameters in the visible description', function() {
        const assistant = loadExecutionMixin();

        assert.strictEqual(
            assistant.getActionDescription('read_file', {
                path: 'plugins/demo/demo.php',
                search: 'function render_settings_page',
                occurrence: 2,
                before_lines: 4,
                after_lines: 12,
                max_length: 4096
            }),
            'Read: plugins/demo/demo.php around "function render_settings_page" (match 2, 4 before, 12 after, max 4096 bytes)'
        );
    });

    it('includes find path scope for glob searches', function() {
        const assistant = loadExecutionMixin();

        assert.strictEqual(
            assistant.getActionDescription('find', {
                path: 'plugins/one',
                glob: '*'
            }),
            'Find files in plugins/one: *'
        );
        assert.strictEqual(
            assistant.getActionDescription('find', {
                path: 'plugins/two',
                glob: '*'
            }),
            'Find files in plugins/two: *'
        );
    });

    it('includes find filters for text searches', function() {
        const assistant = loadExecutionMixin();

        assert.strictEqual(
            assistant.getActionDescription('find', {
                path: 'plugins/demo',
                text: 'getActionDescription',
                file_pattern: '*.js',
                mode: 'paths',
                max_results: 50
            }),
            'Find matching files in plugins/demo for: "getActionDescription" (*.js, paths, max 50)'
        );
    });
});

describe('executePickImage', function() {
    it('preserves picker failure status when upload cannot complete', async function() {
        const assistant = loadExecutionMixin();
        assistant.renderImagePicker = function(toolId, args, onSelect) {
            assert.strictEqual(toolId, 'tool-pick');
            assert.deepStrictEqual(args, { query: 'mountains' });
            onSelect({ error: 'Could not upload selected image' }, false);
        };

        const result = await assistant.executePickImage({
            id: 'tool-pick',
            name: 'pick_image',
            arguments: { query: 'mountains' }
        });

        assert.strictEqual(result.success, false);
        assert.strictEqual(result.result.error, 'Could not upload selected image');
    });
});

describe('REST API descriptions and results', function() {
    it('does not describe an empty rest_api call as GET /', function() {
        const assistant = loadExecutionMixin();

        assert.strictEqual(
            assistant.getActionDescription('rest_api', {}),
            'REST API request'
        );
    });

    it('describes populated rest_api calls with the requested method and path', function() {
        const assistant = loadExecutionMixin();

        assert.strictEqual(
            assistant.getActionDescription('rest_api', {
                method: 'POST',
                path: '/wp/v2/posts'
            }),
            'POST /wp/v2/posts'
        );
    });

    it('adds edit and view URLs to created post REST API results', function() {
        const assistant = loadExecutionMixin({
            adminUrl: 'http://example.test/wp-admin/'
        });

        const result = assistant.enrichRestApiResult(
            { id: 123, link: 'http://example.test/?p=123' },
            'POST',
            '/wp/v2/posts'
        );

        assert.strictEqual(
            result.edit_url,
            'http://example.test/wp-admin/post.php?post=123&action=edit'
        );
        assert.strictEqual(result.view_url, 'http://example.test/?p=123');
    });
});

describe('read-only conversation inspection', function() {
    it('rejects direct tool execution before any tool can run', async function() {
        const assistant = loadExecutionMixin();
        assistant.conversationReadOnly = true;
        await assert.rejects(
            assistant.executeSingleTool({ id: 'write-1', name: 'write_file', arguments: { path: 'example.php', content: 'changed' } }),
            /This conversation is read-only/
        );
    });

    it('does not resume pending tool calls from another authors saved conversation', function() {
        let executed = false;
        const assistant = createAssistant({
            conversationReadOnly: true,
            autoApproveMode: true,
            executeTools() { executed = true; }
        });
        assistant.processToolCalls([
            { id: 'write-1', name: 'write_file', arguments: { path: 'example.php', content: 'changed' } }
        ], 'openai');
        assert.strictEqual(executed, false);
        assert.strictEqual(assistant.pendingActions.length, 0);
    });
});
