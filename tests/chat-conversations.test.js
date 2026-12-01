const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createStorage(initial) {
    const values = new Map(Object.entries(initial || {}));

    return {
        getItem(key) {
            return values.has(key) ? values.get(key) : null;
        },
        setItem(key, value) {
            values.set(key, String(value));
        },
        removeItem(key) {
            values.delete(key);
        },
        values
    };
}

function createJQuery(input, options) {
    options = options || {};
    const elements = new Map();

    function createElement(selector) {
        const state = {
            attrs: {},
            props: {},
            checked: false,
            css: {},
            html: ''
        };

        return {
            0: selector === '#ai-assistant-input' ? input : {},
            length: 1,
            val(value) {
                if (selector !== '#ai-assistant-input') {
                    if (arguments.length === 0) return state.value;
                    state.value = value;
                    return this;
                }

                if (arguments.length === 0) {
                    return input.value;
                }

                input.value = value;
                return this;
            },
            trigger(event) {
                if (selector === '#ai-assistant-input') {
                    input.triggered.push(event);
                }
                return this;
            },
            prop(name, value) {
                if (arguments.length === 1) {
                    return state.props[name];
                }
                state.props[name] = value;
                return this;
            },
            attr(name, value) {
                if (arguments.length === 1) {
                    return state.attrs[name];
                }
                state.attrs[name] = value;
                return this;
            },
            is(query) {
                return query === ':checked' ? state.checked : false;
            },
            html(value) {
                if (arguments.length === 0) {
                    return state.html;
                }
                state.html = value;
                return this;
            },
            text(value) {
                if (arguments.length === 0) {
                    return state.html;
                }
                state.html = value;
                return this;
            },
            empty() {
                state.html = '';
                return this;
            },
            append(value) {
                state.html += value && value.html ? value.html() : String(value || '');
                return this;
            },
            detach() {
                return this;
            },
            addClass() {
                return this;
            },
            removeClass() {
                return this;
            },
            focus() {
                return this;
            },
            css(name, value) {
                if (arguments.length === 1) {
                    return state.css[name];
                }
                state.css[name] = value;
                return this;
            },
            toggle() {
                return this;
            },
            show() {
                state.css.display = '';
                return this;
            },
            hide() {
                state.css.display = 'none';
                return this;
            }
        };
    }

    function $(selector) {
        if (!elements.has(selector)) {
            elements.set(selector, createElement(selector));
        }
        return elements.get(selector);
    }

    $.extend = function(target, source) {
        return Object.assign(target, source);
    };

    $.ajax = function(settings) {
        if (typeof options.ajax === 'function') {
            return options.ajax(settings);
        }
        throw new Error('Unexpected AJAX request: ' + settings.data.action);
    };

    return $;
}

function loadConversationMixin(initialStorage, config, options) {
    options = options || {};
    const input = {
        value: '',
        selectionStart: 0,
        selectionEnd: 0,
        triggered: []
    };
    const aiAssistant = {
        draftHistory: [],
        draftHistoryIndex: -1,
        draftHistoryDraft: '',
        draftHistoryKey: 'aiAssistant_draftHistory',
        draftHistoryMax: 10
    };
    aiAssistant.escapeHtml = text => String(text)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const storage = createStorage(initialStorage);
    const windowObject = Object.assign({
        aiAssistant,
        URL
    }, options.window || {});
    windowObject.aiAssistant = aiAssistant;

    const jQuery = createJQuery(input, options);
    const context = {
        window: windowObject,
        URL,
        jQuery,
        aiAssistantConfig: config || {},
        localStorage: storage,
        fetch: options.fetch,
        btoa(value) {
            return Buffer.from(value, 'binary').toString('base64');
        },
        console
    };

    require('./wp-i18n')(context);
    vm.createContext(context);
    const source = fs.readFileSync(
        path.join(__dirname, '../assets/js/chat-conversations.js'),
        'utf8'
    );
    vm.runInContext(source, context);

    return { assistant: aiAssistant, input, storage, jQuery };
}

describe('draft history', function() {
    it('loads at most the last ten saved user messages', function() {
        const saved = Array.from({ length: 12 }, function(_, index) {
            return 'message ' + index;
        });
        const { assistant, storage } = loadConversationMixin({
            aiAssistant_draftHistory: JSON.stringify(saved)
        });

        assistant.loadDraftHistory();

        assert.deepStrictEqual(Array.from(assistant.draftHistory), saved.slice(0, 10));
        assert.deepStrictEqual(
            JSON.parse(storage.getItem('aiAssistant_draftHistory')),
            saved.slice(0, 10)
        );
    });

    it('uses Up to browse older messages and Down to return to the draft', function() {
        const { assistant, input } = loadConversationMixin();
        assistant.draftHistory = ['newest', 'older', 'oldest'];
        input.value = 'unsent draft';

        assistant.navigateDraftHistory(1);
        assert.strictEqual(input.value, 'newest');
        assert.strictEqual(assistant.draftHistoryIndex, 0);
        assert.strictEqual(input.selectionStart, 'newest'.length);
        assert.strictEqual(input.selectionEnd, 'newest'.length);

        assistant.navigateDraftHistory(1);
        assert.strictEqual(input.value, 'older');
        assert.strictEqual(assistant.draftHistoryIndex, 1);

        assistant.navigateDraftHistory(-1);
        assert.strictEqual(input.value, 'newest');
        assert.strictEqual(assistant.draftHistoryIndex, 0);

        assistant.navigateDraftHistory(-1);
        assert.strictEqual(input.value, 'unsent draft');
        assert.strictEqual(assistant.draftHistoryIndex, -1);
    });
});

describe('auto-approve mode', function() {
    it('defaults on for My WordPress when no saved preference exists', function() {
        const { assistant } = loadConversationMixin(null, {
            homeUrl: 'https://my.wordpress.net/scope:default'
        });

        assistant.restoreAutoApproveMode();

        assert.strictEqual(assistant.autoApproveMode, true);
        assert.strictEqual(assistant.yoloMode, true);
    });

    it('defaults on when the browser is running on My WordPress', function() {
        const { assistant } = loadConversationMixin(null, {
            defaultAutoApproveMode: false,
            homeUrl: 'https://playground.wordpress.net/scope:default'
        }, {
            window: {
                location: new URL('https://my.wordpress.net/scope:default/wp-admin/')
            }
        });

        assistant.restoreAutoApproveMode();

        assert.strictEqual(assistant.autoApproveMode, true);
    });

    it('keeps an explicit saved preference over the My WordPress default', function() {
        const { assistant } = loadConversationMixin({
            aiAssistant_autoApproveMode: '0'
        }, {
            homeUrl: 'https://my.wordpress.net/scope:default'
        });

        assistant.restoreAutoApproveMode();

        assert.strictEqual(assistant.autoApproveMode, false);
        assert.strictEqual(assistant.yoloMode, false);
    });

    it('restores the legacy YOLO preference and saves the new key', function() {
        const { assistant, storage } = loadConversationMixin({
            aiAssistant_yoloMode: '1'
        }, {
            homeUrl: 'http://example.test'
        });

        assistant.restoreAutoApproveMode();
        assistant.saveAutoApproveMode();

        assert.strictEqual(assistant.autoApproveMode, true);
        assert.strictEqual(storage.getItem('aiAssistant_autoApproveMode'), '1');
        assert.strictEqual(storage.getItem('aiAssistant_yoloMode'), null);
    });
});

describe('conversation title generation', function() {
    it('ignores hidden continuation context when building titles', function() {
        const { assistant } = loadConversationMixin();

        assistant.messages = [
            {
                role: 'user',
                content: 'Previous conversation context. This is background only.',
                _hidden: true
            },
            { role: 'user', content: 'Help me finish the checkout badge.' },
            { role: 'assistant', content: 'I will inspect the badge code.' }
        ];

        assert.strictEqual(
            assistant.getFirstUserTextForTitle(),
            'Help me finish the checkout badge.'
        );
        assert.match(
            assistant.buildConversationTitleContext(),
            /^User: Help me finish the checkout badge\.\nAssistant: I will inspect the badge code\.$/
        );
    });

    it('uses the active Anthropic conversation model and endpoint', async function() {
        const fetchCalls = [];
        let savedTitle = '';
        const { assistant } = loadConversationMixin(null, {}, {
            fetch(url, settings) {
                fetchCalls.push({ url, settings });
                return Promise.resolve({
                    json() {
                        return Promise.resolve({
                            content: [{ text: 'Title Bug Fix' }]
                        });
                    }
                });
            }
        });

        assistant.messages = [
            { role: 'user', content: 'Why is title generation using an unavailable model?' },
            { role: 'assistant', content: 'It is hard-coded.' }
        ];
        assistant.conversationProvider = 'anthropic';
        assistant.conversationModel = 'claude-sonnet-4-20250514';
        assistant.titleGenerationToken = 0;
        assistant.getProvider = function() { return 'anthropic'; };
        assistant.getModel = function() { return 'fallback-model'; };
        assistant.getApiKey = function() { return 'test-key'; };
        assistant.getProviderEndpoint = function() { return 'https://example.test/v1/messages'; };
        assistant.isConnectorsMode = function() { return false; };
        assistant.saveConversation = function() {
            savedTitle = this.conversationTitle;
        };

        assistant.generateConversationTitle();
        await new Promise(function(resolve) { setImmediate(resolve); });
        await new Promise(function(resolve) { setImmediate(resolve); });

        assert.strictEqual(fetchCalls.length, 1);
        assert.strictEqual(fetchCalls[0].url, 'https://example.test/v1/messages');
        assert.strictEqual(
            JSON.parse(fetchCalls[0].settings.body).model,
            'claude-sonnet-4-20250514'
        );
        assert.strictEqual(savedTitle, 'Title Bug Fix');
    });
});

describe('conversation exports', function() {
    it('sends the system prompt when saving a conversation', function() {
        let postedData = null;
        const { assistant } = loadConversationMixin(null, {
            ajaxUrl: '/admin-ajax.php',
            nonce: 'nonce'
        }, {
            ajax(settings) {
                postedData = settings.data;
                settings.success({
                    success: true,
                    data: {
                        conversation_id: 77,
                        title: 'Saved conversation'
                    }
                });
                settings.complete();
            }
        });

        assistant.messages = [{ role: 'user', content: 'Save this.' }];
        assistant.systemPrompt = 'Stored system prompt.';
        assistant.conversationId = 0;
        assistant.conversationTitle = 'Saved conversation';
        assistant.getProvider = function() { return 'openai'; };
        assistant.getModel = function() { return 'gpt-test'; };
        assistant.getTokenUsageSummary = function() {
            return {
                version: 1,
                input_tokens: 10,
                output_tokens: 3,
                total_tokens: 13,
                source: 'provider'
            };
        };
        assistant.updateSidebarSelection = function() {};
        assistant.updateSummarizeButton = function() {};
        assistant.updateExportButton = function() {};

        assistant.saveConversation(true);

        assert.strictEqual(postedData.system_prompt, 'Stored system prompt.');
        assert.deepStrictEqual(JSON.parse(postedData.token_usage), {
            version: 1,
            input_tokens: 10,
            output_tokens: 3,
            total_tokens: 13,
            source: 'provider'
        });
    });

    it('reads export formats from localized config', function() {
        const { assistant } = loadConversationMixin(null, {
            conversationExportFormats: [
                { format: 'markdown', label: 'Markdown', extension: 'md' },
                { format: 'html', label: 'HTML', extension: 'html' },
                { format: 'json', label: 'JSON', extension: 'json' },
                { label: 'Broken' }
            ]
        });

        assert.deepStrictEqual(assistant.getConversationExportFormats(), [
            { format: 'markdown', label: 'Markdown', extension: 'md' },
            { format: 'html', label: 'HTML', extension: 'html' },
            { format: 'json', label: 'JSON', extension: 'json' }
        ]);
    });

    it('builds a nonce-protected export download URL', function() {
        const { assistant } = loadConversationMixin(null, {
            conversationExportUrl: 'http://example.test/wp-admin/admin-post.php?action=ai_assistant_export_conversation',
            nonce: 'nonce value'
        });

        assistant.conversationId = 42;

        assert.strictEqual(
            assistant.buildConversationExportUrl('markdown'),
            'http://example.test/wp-admin/admin-post.php?action=ai_assistant_export_conversation&conversation_id=42&format=markdown&_wpnonce=nonce%20value'
        );

        assert.strictEqual(
            assistant.buildConversationExportUrl('html', true),
            'http://example.test/wp-admin/admin-post.php?action=ai_assistant_export_conversation&conversation_id=42&format=html&include_tool_calls=1&_wpnonce=nonce%20value'
        );
    });

    it('downloads an existing conversation export without saving first', function() {
        const { assistant } = loadConversationMixin(null, {
            conversationExportUrl: 'http://example.test/wp-admin/admin-post.php?action=ai_assistant_export_conversation',
            nonce: 'nonce value'
        });
        let saveCalled = false;
        let downloadUrl = '';

        assistant.messages = [{ role: 'user', content: 'Export this.' }];
        assistant.conversationId = 42;
        assistant.saveConversation = function() {
            saveCalled = true;
        };
        assistant.startConversationExportDownload = function(url) {
            downloadUrl = url;
        };

        assistant.exportConversation('markdown');

        assert.strictEqual(saveCalled, false);
        assert.strictEqual(
            downloadUrl,
            'http://example.test/wp-admin/admin-post.php?action=ai_assistant_export_conversation&conversation_id=42&format=markdown&_wpnonce=nonce%20value'
        );
    });

    it('saves a new unsaved conversation before export', function() {
        const { assistant } = loadConversationMixin(null, {
            conversationExportUrl: 'http://example.test/wp-admin/admin-post.php?action=ai_assistant_export_conversation',
            nonce: 'nonce value'
        });
        let saveCalled = false;
        let downloadUrl = '';

        assistant.messages = [{ role: 'user', content: 'Export this.' }];
        assistant.conversationId = 0;
        assistant.saveConversation = function(silent, callback) {
            saveCalled = silent;
            this.conversationId = 99;
            callback(true);
        };
        assistant.startConversationExportDownload = function(url) {
            downloadUrl = url;
        };

        assistant.exportConversation('json');

        assert.strictEqual(saveCalled, true);
        assert.strictEqual(
            downloadUrl,
            'http://example.test/wp-admin/admin-post.php?action=ai_assistant_export_conversation&conversation_id=99&format=json&_wpnonce=nonce%20value'
        );
    });
});

describe('conversation area suggestions', function() {
    it('offers standalone continuation for the auto-loaded conversation until interaction', function() {
        const { assistant } = loadConversationMixin();

        assistant.isFullPage = false;
        assistant.conversationId = 42;
        assistant.standaloneContinuationOfferConversationId = 42;
        assistant.messages = [{ role: 'user', content: 'Previous chat' }];
        assistant.pendingNewChat = false;
        assistant.conversationInteracted = false;

        assert.strictEqual(assistant.shouldOfferStandaloneContinuation(), true);

        assistant.markConversationInteracted();
        assert.strictEqual(assistant.shouldOfferStandaloneContinuation(), false);
    });

    it('offers a plain new chat for recent standalone continuations', function() {
        const { assistant } = loadConversationMixin({
            aiAssistant_lastUrlContextAt: String(Date.now())
        });

        assistant.newChatSuggestionMaxAgeMs = 60 * 60 * 1000;
        assistant.restoreUrlComponentContext();
        assistant.messages = [{ role: 'user', content: 'Previous chat', _ts: Date.now() }];

        const html = assistant.getAreaChangeSuggestionHtml(true);

        assert.match(html, /Previous chat loaded/);
        assert.match(html, /id="ai-assistant-area-new-chat"/);
        assert.doesNotMatch(html, /area-compact-new-chat/);
    });

    it('offers only a plain new chat for stale standalone continuations', function() {
        const { assistant } = loadConversationMixin({
            aiAssistant_lastUrlContextAt: String(Date.now() - (2 * 60 * 60 * 1000))
        });

        assistant.newChatSuggestionMaxAgeMs = 60 * 60 * 1000;
        assistant.restoreUrlComponentContext();
        assistant.messages = [{ role: 'user', content: 'Previous chat', _ts: Date.now() - (2 * 60 * 60 * 1000) }];

        const html = assistant.getAreaChangeSuggestionHtml(true);

        assert.match(html, /id="ai-assistant-area-new-chat"/);
        assert.doesNotMatch(html, /id="ai-assistant-area-compact-new-chat"/);
        assert.match(html, /Start a new chat/);
    });

    it('does not update the stored URL component until interaction', function() {
        const { assistant, storage } = loadConversationMixin({
            aiAssistant_lastUrlComponent: 'my-apps'
        }, {
            urlComponent: 'other-app'
        });

        assistant.restoreUrlComponentContext();

        assert.strictEqual(assistant.getCurrentUrlComponent(), 'other-app');
        assert.strictEqual(assistant.previousUrlComponent, 'my-apps');
        assert.strictEqual(storage.getItem('aiAssistant_lastUrlComponent'), 'my-apps');
        assert.ok(parseInt(storage.getItem('aiAssistant_lastUrlContextAt'), 10) > 0);
    });

    it('keeps suggesting across reload until interaction updates the stored component', function() {
        const { assistant, storage } = loadConversationMixin({
            aiAssistant_lastUrlComponent: 'my-apps',
            aiAssistant_lastUrlContextAt: String(Date.now())
        }, {
            urlComponent: 'other-app'
        });

        assistant.restoreUrlComponentContext();
        assistant.messages = [{ role: 'user', content: 'Current chat' }];

        assert.strictEqual(assistant.shouldSuggestNewChatForCurrentArea(), true);

        assistant.markConversationInteracted();
        assert.strictEqual(assistant.shouldSuggestNewChatForCurrentArea(), false);
        assert.strictEqual(storage.getItem('aiAssistant_lastUrlComponent'), 'other-app');
        assert.ok(parseInt(storage.getItem('aiAssistant_lastUrlContextAt'), 10) >= assistant.previousUrlContextAt);

        assistant.messages = [];
        assistant.conversationInteracted = false;
        assert.strictEqual(assistant.shouldSuggestNewChatForCurrentArea(), false);
    });

    it('suggests a new chat when the last conversation context is stale', function() {
        const { assistant } = loadConversationMixin({
            aiAssistant_lastUrlComponent: 'my-apps',
            aiAssistant_lastUrlContextAt: String(Date.now() - (2 * 60 * 60 * 1000))
        }, {
            urlComponent: 'my-apps'
        });

        assistant.newChatSuggestionMaxAgeMs = 60 * 60 * 1000;
        assistant.restoreUrlComponentContext();
        assistant.messages = [{ role: 'user', content: 'Current chat' }];

        assert.strictEqual(assistant.shouldSuggestNewChatForCurrentArea(), true);
    });

    it('does not suggest a new chat for recent context in the same area', function() {
        const { assistant } = loadConversationMixin({
            aiAssistant_lastUrlComponent: 'my-apps',
            aiAssistant_lastUrlContextAt: String(Date.now())
        }, {
            urlComponent: 'my-apps'
        });

        assistant.newChatSuggestionMaxAgeMs = 60 * 60 * 1000;
        assistant.restoreUrlComponentContext();
        assistant.messages = [{ role: 'user', content: 'Current chat' }];

        assert.strictEqual(assistant.shouldSuggestNewChatForCurrentArea(), false);
    });

    it('uses stored message timestamps for stale chat suggestions when available', function() {
        const { assistant } = loadConversationMixin({
            aiAssistant_lastUrlComponent: 'my-apps',
            aiAssistant_lastUrlContextAt: String(Date.now())
        }, {
            urlComponent: 'my-apps'
        });

        assistant.newChatSuggestionMaxAgeMs = 60 * 60 * 1000;
        assistant.restoreUrlComponentContext();
        assistant.messages = [{ role: 'user', content: 'Current chat', _ts: Date.now() - (2 * 60 * 60 * 1000) }];

        assert.strictEqual(assistant.shouldSuggestNewChatForCurrentArea(), true);
    });

    it('prefers a recent message timestamp over an old context timestamp', function() {
        const { assistant } = loadConversationMixin({
            aiAssistant_lastUrlComponent: 'my-apps',
            aiAssistant_lastUrlContextAt: String(Date.now() - (2 * 60 * 60 * 1000))
        }, {
            urlComponent: 'my-apps'
        });

        assistant.newChatSuggestionMaxAgeMs = 60 * 60 * 1000;
        assistant.restoreUrlComponentContext();
        assistant.messages = [{ role: 'user', content: 'Current chat', _ts: Date.now() }];

        assert.strictEqual(assistant.shouldSuggestNewChatForCurrentArea(), false);
    });
});

describe('conversation page history', function() {
    it('builds a conversation URL while preserving unrelated query params', function() {
        const { assistant } = loadConversationMixin(null, {}, {
            window: {
                location: new URL('http://example.test/ai-assistant/conversations/?conversation=12&filter=open#messages')
            }
        });

        assert.strictEqual(
            assistant.getConversationRouteUrl(34),
            '/ai-assistant/conversations/?filter=open&conversation=34#messages'
        );
        assert.strictEqual(
            assistant.getConversationRouteUrl(0),
            '/ai-assistant/conversations/?filter=open#messages'
        );
    });

    it('pushes a conversation URL on the full-page conversations app', function() {
        const pushed = [];
        const location = new URL('http://example.test/ai-assistant/conversations/');
        const { assistant } = loadConversationMixin(null, {}, {
            window: {
                location,
                history: {
                    pushState(state, title, url) {
                        pushed.push({ state, title, url });
                        const next = new URL(url, location.href);
                        location.href = next.href;
                    },
                    replaceState() {}
                }
            }
        });

        assistant.isFullPage = true;
        assistant.updateConversationRoute(42);

        assert.strictEqual(pushed.length, 1);
        assert.strictEqual(pushed[0].state.aiAssistantConversationId, 42);
        assert.strictEqual(pushed[0].title, '');
        assert.strictEqual(pushed[0].url, '/ai-assistant/conversations/?conversation=42');
    });

    it('loads the URL conversation on browser history navigation without pushing again', function() {
        let popstateHandler = null;
        let loadedConversationId = 0;
        let loadOptions = null;
        const { assistant } = loadConversationMixin(null, {}, {
            window: {
                location: new URL('http://example.test/ai-assistant/conversations/?conversation=42'),
                history: {
                    pushState() {},
                    replaceState() {}
                },
                addEventListener(type, handler) {
                    if (type === 'popstate') {
                        popstateHandler = handler;
                    }
                }
            }
        });

        assistant.isFullPage = true;
        assistant.conversationId = 12;
        assistant.loadConversation = function(conversationId, options) {
            loadedConversationId = conversationId;
            loadOptions = options;
        };

        assistant.bindConversationHistoryEvents();
        popstateHandler();

        assert.strictEqual(loadedConversationId, 42);
        assert.strictEqual(loadOptions.updateHistory, false);
    });

    it('restores the default recent conversation for a bare conversations URL history entry', function() {
        let popstateHandler = null;
        let recentOptions = null;
        let newChatStarted = false;
        const { assistant } = loadConversationMixin(null, {}, {
            window: {
                location: new URL('http://example.test/ai-assistant/conversations/'),
                history: {
                    pushState() {},
                    replaceState() {}
                },
                addEventListener(type, handler) {
                    if (type === 'popstate') {
                        popstateHandler = handler;
                    }
                }
            }
        });

        assistant.isFullPage = true;
        assistant.conversationId = 42;
        assistant.messages = [{ role: 'user', content: 'Current conversation' }];
        assistant.loadMostRecentConversation = function(options) {
            recentOptions = options;
        };
        assistant.startNewChat = function() {
            newChatStarted = true;
        };

        assistant.bindConversationHistoryEvents();
        popstateHandler({ state: null });

        assert.strictEqual(newChatStarted, false);
        assert.strictEqual(recentOptions.updateHistory, false);
    });

    it('restores new chat state for a pushed bare conversations URL', function() {
        let popstateHandler = null;
        let newChatOptions = null;
        let recentLoaded = false;
        const { assistant } = loadConversationMixin(null, {}, {
            window: {
                location: new URL('http://example.test/ai-assistant/conversations/'),
                history: {
                    pushState() {},
                    replaceState() {}
                },
                addEventListener(type, handler) {
                    if (type === 'popstate') {
                        popstateHandler = handler;
                    }
                }
            }
        });

        assistant.isFullPage = true;
        assistant.conversationId = 42;
        assistant.loadMostRecentConversation = function() {
            recentLoaded = true;
        };
        assistant.startNewChat = function(options) {
            newChatOptions = options;
        };

        assistant.bindConversationHistoryEvents();
        popstateHandler({ state: { aiAssistantConversationId: 0 } });

        assert.strictEqual(recentLoaded, false);
        assert.strictEqual(newChatOptions.updateHistory, false);
    });
});

describe('loading recent conversations', function() {
    it('keeps the message pane visible while loading a saved conversation', function() {
        let request = null;
        const { assistant, jQuery } = loadConversationMixin(null, {
            ajaxUrl: '/admin-ajax.php',
            nonce: 'nonce'
        }, {
            ajax(settings) {
                request = settings;
            }
        });

        assistant.loadConversation(42);

        assert.strictEqual(request.data.action, 'ai_assistant_load_conversation');
        assert.notStrictEqual(jQuery('#ai-assistant-messages').css('visibility'), 'hidden');
    });

    it('keeps the message pane visible while looking up the most recent conversation', function() {
        let request = null;
        const { assistant, jQuery } = loadConversationMixin(null, {
            ajaxUrl: '/admin-ajax.php',
            nonce: 'nonce'
        }, {
            ajax(settings) {
                request = settings;
            }
        });

        assistant.loadMostRecentConversation();

        assert.strictEqual(request.data.action, 'ai_assistant_list_conversations');
        assert.strictEqual(request.data.own_only, 1);
        assert.notStrictEqual(jQuery('#ai-assistant-messages').css('visibility'), 'hidden');
    });

    it('loads the newest conversation that has saved messages', function() {
        let loadedConversationId = 0;
        let loadOptions = null;
        let welcomeLoaded = false;
        const { assistant } = loadConversationMixin(null, {
            ajaxUrl: '/admin-ajax.php',
            nonce: 'nonce'
        }, {
            ajax(settings) {
                assert.strictEqual(settings.data.action, 'ai_assistant_list_conversations');
                settings.success({
                    success: true,
                    data: {
                        conversations: [
                            { id: 10, message_count: 0 },
                            { id: 11, message_count: '0' },
                            { id: 12, message_count: '3' }
                        ]
                    }
                });
            }
        });

        assistant.loadConversation = function(conversationId, options) {
            loadedConversationId = conversationId;
            loadOptions = options;
        };
        assistant.loadWelcomeMessage = function() {
            welcomeLoaded = true;
        };
        assistant.updateExportButton = function() {};

        assistant.loadMostRecentConversation({
            updateHistory: false,
            offerStandaloneContinuation: true
        });

        assert.strictEqual(loadedConversationId, 12);
        assert.strictEqual(loadOptions.updateHistory, false);
        assert.strictEqual(loadOptions.offerStandaloneContinuation, true);
        assert.strictEqual(welcomeLoaded, false);
    });

    it('starts fresh and offers the previous chat when the remembered area differs', function() {
        let loadedConversationId = 0;
        let welcomeLoaded = false;
        let tokenCountUpdated = false;
        let exportButtonUpdated = false;
        const { assistant, jQuery } = loadConversationMixin({
            aiAssistant_lastUrlComponent: 'my-apps',
            aiAssistant_lastUrlContextAt: String(Date.now())
        }, {
            ajaxUrl: '/admin-ajax.php',
            nonce: 'nonce',
            urlComponent: 'other-app'
        }, {
            ajax(settings) {
                settings.success({
                    success: true,
                    data: {
                        conversations: [
                            { id: 12, title: 'Old work', message_count: '3' }
                        ]
                    }
                });
            }
        });

        assistant.restoreUrlComponentContext();
        assistant.isStandaloneConversationPanel = function() {
            return true;
        };
        assistant.loadConversation = function(conversationId) {
            loadedConversationId = conversationId;
        };
        assistant.getProvider = function() {
            return 'openai';
        };
        assistant.getModel = function() {
            return 'gpt-4.1';
        };
        assistant.loadWelcomeMessage = function() {
            welcomeLoaded = true;
        };
        assistant.updateSendButton = function() {};
        assistant.updateTokenCount = function() {
            tokenCountUpdated = true;
        };
        assistant.updateExportButton = function() {
            exportButtonUpdated = true;
        };
        assistant.updateSummarizeButton = function() {};
        assistant.updateSidebarSelection = function() {};
        assistant.setNewChatControlState = function() {};
        assistant.clearToolCards = function() {
            this.toolCardsCleared = true;
        };
        assistant.clearQueuedMessages = function() {
            this.queuedMessagesCleared = true;
        };
        assistant.renderPendingAttachments = function() {
            this.pendingAttachmentsRendered = true;
        };
        assistant.scrollToBottom = function() {};
        assistant.messages = [{ role: 'user', content: 'Stale message' }];
        assistant.pendingActions = [{ id: 'stale-action' }];
        assistant.pendingAttachments = [{ name: 'stale-file.txt' }];
        assistant.pendingNewChat = true;
        assistant.pendingNewChatProvider = 'anthropic';
        assistant.pendingNewChatModel = 'claude';

        assistant.loadMostRecentConversation({
            updateHistory: false,
            offerStandaloneContinuation: true
        });

        assert.strictEqual(loadedConversationId, 0);
        assert.strictEqual(welcomeLoaded, true);
        assert.strictEqual(tokenCountUpdated, true);
        assert.strictEqual(exportButtonUpdated, true);
        assert.strictEqual(assistant.conversationId, 0);
        assert.strictEqual(assistant.messages.length, 0);
        assert.strictEqual(assistant.pendingActions.length, 0);
        assert.strictEqual(assistant.pendingAttachments.length, 0);
        assert.strictEqual(assistant.pendingNewChat, false);
        assert.strictEqual(assistant.pendingNewChatProvider, '');
        assert.strictEqual(assistant.pendingNewChatModel, '');
        assert.strictEqual(assistant.toolCardsCleared, true);
        assert.strictEqual(assistant.queuedMessagesCleared, true);
        assert.strictEqual(assistant.pendingAttachmentsRendered, true);
        assert.strictEqual(assistant.previousAvailableConversation.id, 12);
        assert.match(jQuery('#ai-assistant-area-suggestion').html(), /Previous chat available/);
        assert.match(jQuery('#ai-assistant-area-suggestion').html(), /id="ai-assistant-area-load-previous-chat"/);
    });

    it('shows a fresh welcome when only empty conversations exist', function() {
        let loadedConversationId = 0;
        let welcomeLoaded = false;
        let exportButtonUpdated = false;
        const { assistant } = loadConversationMixin(null, {
            ajaxUrl: '/admin-ajax.php',
            nonce: 'nonce'
        }, {
            ajax(settings) {
                settings.success({
                    success: true,
                    data: {
                        conversations: [
                            { id: 10, message_count: 0 },
                            { id: 11, message_count: '0' }
                        ]
                    }
                });
            }
        });

        assistant.loadConversation = function(conversationId) {
            loadedConversationId = conversationId;
        };
        assistant.loadWelcomeMessage = function() {
            welcomeLoaded = true;
        };
        assistant.updateExportButton = function() {
            exportButtonUpdated = true;
        };

        assistant.loadMostRecentConversation();

        assert.strictEqual(loadedConversationId, 0);
        assert.strictEqual(welcomeLoaded, true);
        assert.strictEqual(exportButtonUpdated, true);
    });
});

describe('provider request persistence', function() {
    it('includes the latest request in conversation saves', function() {
        const { assistant } = loadConversationMixin();
        assistant.getEncodedMessagesForSave = () => 'encoded';
        assistant.getConversationTitleForSave = () => 'Conversation';
        assistant.getProvider = () => 'local';
        assistant.getModel = () => 'test';
        assistant.lastProviderRequest = {
            provider: 'local', timestamp: '2026-11-14T12:00:00Z',
            json: '{"messages":[],"parameters":{}}'
        };
        const data = assistant.getConversationSaveData();
        assert.deepEqual(JSON.parse(data.last_provider_request), assistant.lastProviderRequest);
        assistant.lastProviderRequest = null;
        assert.equal(assistant.getConversationSaveData().last_provider_request, 'null');
    });
});

describe('translated conversation controls', function() {
    it('uses the plugin domain and escapes translated attribute text', function() {
        const calls = [];
        const { assistant } = loadConversationMixin({}, {}, {
            window: { wp: { i18n: {
                __(text, domain) {
                    calls.push([text, domain]);
                    return text === 'Delete' ? 'Löschen "jetzt"' : text;
                }
            } } }
        });
        assistant.escapeHtml = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;');
        assistant.escapeAttribute = text => assistant.escapeHtml(text).replace(/"/g, '&quot;');
        const html = assistant.renderConversationGroup([{ id: 1, title: 'Example' }]);
        assert.match(html, /title="Löschen &quot;jetzt&quot;"/);
        assert.deepEqual(calls, [['Delete', 'ai-assistant']]);
    });
});


describe('conversation author view', function() {
    it('selects the opened conversation owner and refreshes the sidebar once', function() {
        const { assistant, jQuery } = loadConversationMixin();
        jQuery('#ai-conversation-author').val('2');
        let refreshes = 0;
        let requestedAuthor;
        assistant.loadSidebarConversations = function() {
            refreshes++;
            requestedAuthor = jQuery('#ai-conversation-author').val();
        };
        assistant.syncConversationAuthorView(8);
        assert.strictEqual(jQuery('#ai-conversation-author').val(), '8');
        assert.strictEqual(requestedAuthor, '8');
        assistant.syncConversationAuthorView(8);
        assert.strictEqual(refreshes, 1);
    });
});
