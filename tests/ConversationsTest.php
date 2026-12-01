<?php
namespace AI_Assistant\Tests;

use AI_Assistant\Conversations;
use PHPUnit\Framework\TestCase;

class ConversationsTest extends TestCase {

    private Conversations $conversations;

    protected function setUp(): void {
        $GLOBALS['wp_test_filters']['ai_assistant_conversation_export_formats'] = [];
        $GLOBALS['wp_test_filters']['ai_assistant_conversation_export_markdown'] = [];
        $GLOBALS['wp_test_filters']['ai_assistant_conversation_export_html'] = [];
        $GLOBALS['wp_test_filters']['ai_assistant_conversation_export_json'] = [];
        $GLOBALS['wp_test_filters']['ai_assistant_conversation_export_epub'] = [];
        $GLOBALS['wp_test_filters']['ai_assistant_conversation_export_shrink_tool_calls'] = [];
        $this->conversations = new Conversations();
    }

    public function test_only_administrators_can_access_another_authors_conversations(): void {
        $previous_caps = $GLOBALS['wp_test_capabilities'];
        try {
            $GLOBALS['wp_test_capabilities']['edit_others_posts'] = true;
            $GLOBALS['wp_test_capabilities']['manage_options'] = false;
            $this->assertTrue(Conversations::can_access_author(get_current_user_id()));
            $this->assertFalse(Conversations::can_access_author(get_current_user_id() + 1));

            $GLOBALS['wp_test_capabilities']['manage_options'] = true;
            $this->assertTrue(Conversations::can_access_author(get_current_user_id() + 1));
            $this->assertFalse(Conversations::can_access_author(get_current_user_id() + 1, true));
            $this->assertTrue(Conversations::can_access_author(get_current_user_id(), true));
        } finally {
            $GLOBALS['wp_test_capabilities'] = $previous_caps;
        }
    }

    public function test_conversation_lists_default_to_self_even_for_administrators(): void {
        $previous_caps = $GLOBALS['wp_test_capabilities'];
        $other_author = get_current_user_id() + 1;
        try {
            $GLOBALS['wp_test_capabilities']['manage_options'] = true;
            $this->assertSame(get_current_user_id(), Conversations::get_list_author_id());
            $this->assertSame($other_author, Conversations::get_list_author_id($other_author));
            $this->assertSame(get_current_user_id(), Conversations::get_list_author_id($other_author, true));
            $GLOBALS['wp_test_capabilities']['manage_options'] = false;
            $this->assertSame(get_current_user_id(), Conversations::get_list_author_id($other_author));
        } finally {
            $GLOBALS['wp_test_capabilities'] = $previous_caps;
        }
    }

    public function test_provider_request_preserves_exact_json_and_rejects_invalid_envelopes(): void {
        $method = new \ReflectionMethod(Conversations::class, 'validate_provider_request_json');
        $payload = '{"messages":[{"content":"A \\"quote\\" and \\n"}],"parameters":{}}';
        $envelope = json_encode(['provider' => 'local', 'timestamp' => '2026-11-14T12:00:00Z', 'json' => $payload]);
        $stored = $method->invoke($this->conversations, $envelope);
        $this->assertNotNull($stored);
        $this->assertSame($payload, json_decode($stored)->json);
        foreach (['null', '{}', 'invalid', '{"provider":"local","timestamp":"now","json":"[]"}'] as $invalid) {
            $this->assertNull($method->invoke($this->conversations, $invalid));
        }
    }

    public function test_export_formats_for_config_exposes_default_formats_without_callbacks(): void {
        $formats = $this->conversations->get_export_formats_for_config();

        $this->assertContains('markdown', array_column($formats, 'format'));
        $this->assertContains('html', array_column($formats, 'format'));
        $this->assertContains('json', array_column($formats, 'format'));

        foreach ($formats as $format) {
            $this->assertArrayHasKey('label', $format);
            $this->assertArrayHasKey('extension', $format);
            $this->assertArrayNotHasKey('callback', $format);
        }
    }

    public function test_custom_export_format_uses_registered_export_filter(): void {
        add_filter('ai_assistant_conversation_export_formats', function($formats) {
            $formats['epub'] = [
                'label' => 'EPUB',
                'description' => 'E-reader friendly conversation export.',
                'extension' => 'epub',
                'mime' => 'application/epub+zip',
            ];

            return $formats;
        });
        add_filter('ai_assistant_conversation_export_epub', [self::class, 'exportSampleEpub'], 10, 3);

        $conversation = $this->sampleConversation();
        $formats = $this->conversations->get_export_formats($conversation);

        $method = new \ReflectionMethod($this->conversations, 'export_conversation_with_registered_format');
        $method->setAccessible(true);
        $result = $method->invoke($this->conversations, 'epub', $conversation, $formats['epub']);

        $this->assertSame([
            'filename' => 'conversation.epub',
            'mime' => 'application/epub+zip',
            'content' => 'EPUB: Test Conversation',
        ], $result);
    }

    public function test_markdown_export_includes_metadata_summary_and_messages(): void {
        $conversation = $this->sampleConversation();
        $conversation['include_tool_calls'] = true;
        $markdown = $this->conversations->export_conversation_as_markdown($conversation, [
            'extension' => 'md',
            'mime' => 'text/markdown',
        ]);

        $this->assertStringContainsString('# Test Conversation', $markdown);
        $this->assertStringContainsString('- Conversation ID: 123', $markdown);
        $this->assertStringContainsString('- Messages: 2', $markdown);
        $this->assertStringContainsString('- Tool calls: 1', $markdown);
        $this->assertStringContainsString('- Author: Ada Lovelace', $markdown);
        $this->assertStringContainsString('## Summary', $markdown);
        $this->assertStringContainsString('Short summary.', $markdown);
        $this->assertStringContainsString('### Ada Lovelace', $markdown);
        $this->assertStringNotContainsString('### User', $markdown);
        $this->assertStringContainsString('### Tool result', $markdown);
        $this->assertStringContainsString('Please inspect this.', $markdown);
        $this->assertStringContainsString('[Tool: read_file]', $markdown);
        $this->assertStringContainsString('read_file content omitted from export', $markdown);
        $this->assertStringNotContainsString('secret file contents', $markdown);
        $this->assertStringNotContainsString('toolu_01', $markdown);
    }

    public function test_markdown_export_omits_tool_calls_by_default(): void {
        $markdown = $this->conversations->export_conversation_as_markdown($this->sampleConversation(), [
            'extension' => 'md',
            'mime' => 'text/markdown',
        ]);

        $this->assertStringContainsString('I will check the file.', $markdown);
        $this->assertStringContainsString('- Messages: 2', $markdown);
        $this->assertStringContainsString('- Tool calls: 1', $markdown);
        $this->assertStringNotContainsString('[Tool: read_file]', $markdown);
        $this->assertStringNotContainsString('secret file contents', $markdown);
    }

    public function test_html_export_returns_standalone_document(): void {
        $html = $this->conversations->export_conversation_as_html($this->sampleConversation(), [
            'extension' => 'html',
            'mime' => 'text/html',
        ]);

        $this->assertStringStartsWith('<!doctype html>', $html);
        $this->assertStringContainsString('<title>Test Conversation</title>', $html);
        $this->assertStringContainsString('<main class="ai-export-shell">', $html);
        $this->assertStringContainsString('<div id="ai-assistant-messages" class="ai-export-messages">', $html);
        $this->assertStringContainsString('<dt>Messages</dt><dd>2</dd>', $html);
        $this->assertStringContainsString('<dt>Tool calls</dt><dd>1</dd>', $html);
        $this->assertStringContainsString('<dt>Author</dt><dd>Ada Lovelace</dd>', $html);
        $this->assertStringContainsString('<dt>Created</dt><dd>May 13, 2026 at 10:00 AM</dd>', $html);
        $this->assertStringNotContainsString('<dt>Modified</dt>', $html);
        $this->assertStringContainsString('<section class="ai-message ai-message-user" aria-label="Ada Lovelace">', $html);
        $this->assertStringContainsString('<span class="ai-message-role">Ada Lovelace</span>', $html);
        $this->assertStringContainsString('<div class="ai-message-content"><p>Please inspect this.</p>', $html);
        $this->assertStringContainsString('<section class="ai-message ai-message-assistant" aria-label="Assistant">', $html);
        $this->assertStringContainsString('Short summary.', $html);
        $this->assertStringContainsString('Please inspect this.', $html);
        $this->assertStringContainsString('<h2>Export Heading</h2>', $html);
        $this->assertStringContainsString('<strong>bold</strong>', $html);
        $this->assertStringContainsString('<em>emphasis</em>', $html);
        $this->assertStringContainsString('<code>inline</code>', $html);
        $this->assertStringContainsString('<a href="https://example.com/docs">docs</a>', $html);
        $this->assertStringContainsString('<pre><code class="language-php">echo &quot;safe&quot;;</code></pre>', $html);
        $this->assertStringNotContainsString('[Tool: read_file]', $html);
    }

    public static function jsonExportInputs(): array {
        return [
            'raw input with default transcript settings' => [false],
            'prepared input with tool calls enabled' => [true],
        ];
    }

    /** @dataProvider jsonExportInputs */
    public function test_json_export_keeps_raw_payload_without_prepared_representations(bool $prepare_messages): void {
        $conversation = $this->sampleConversation();
        if ($prepare_messages) {
            $conversation['include_tool_calls'] = true;
            $conversation = $this->conversations->prepare_conversation_messages_for_export($conversation, [
                'extension' => 'json',
                'mime' => 'application/json',
            ]);
        }

        $payload = $this->conversations->export_conversation_as_json($conversation, [
            'extension' => 'json',
            'mime' => 'application/json',
        ]);

        $this->assertSame('application/json', $payload['mime']);
        $this->assertStringEndsWith('.json', $payload['filename']);
        $this->assertStringContainsString('secret file contents', $payload['content']);

        $decoded = json_decode($payload['content'], true);
        $this->assertSame('ai-assistant-conversation-export/v1', $decoded['schema']);
        $this->assertSame(123, $decoded['conversation']['id']);
        $this->assertSame('Ada Lovelace', $decoded['conversation']['author_display_name']);
        $this->assertArrayNotHasKey('system_prompt', $decoded['conversation']);
        $this->assertSame('system', $decoded['conversation']['messages'][0]['role']);
        $this->assertSame('Stored system prompt.', $decoded['conversation']['messages'][0]['content']);
        $this->assertSame('user', $decoded['conversation']['messages'][1]['role']);
        $this->assertArrayNotHasKey('markdown', $decoded['conversation']['messages'][1]);
        $this->assertArrayNotHasKey('html', $decoded['conversation']['messages'][1]);
        $this->assertArrayNotHasKey('markdown', $decoded['conversation']['messages'][2]);
        $this->assertArrayNotHasKey('html', $decoded['conversation']['messages'][2]);
        $this->assertStringNotContainsString('<h2>Export Heading</h2>', $payload['content']);
        $this->assertStringNotContainsString('[Tool: read_file]', $payload['content']);
    }

    public function test_prepare_conversation_messages_for_export_adds_only_distinct_markdown_and_html(): void {
        $conversation = $this->sampleConversation();
        $conversation['include_tool_calls'] = true;

        $prepared = $this->conversations->prepare_conversation_messages_for_export($conversation, [
            'extension' => 'html',
            'mime' => 'text/html',
        ]);

        $this->assertArrayNotHasKey('markdown', $prepared['messages'][0]);
        $this->assertStringContainsString('<h2>Export Heading</h2>', $prepared['messages'][0]['html']);
        $this->assertStringContainsString('[Tool: read_file]', $prepared['messages'][1]['markdown']);
        $this->assertStringNotContainsString('toolu_01', $prepared['messages'][1]['markdown']);
        $this->assertStringContainsString('read_file content omitted from export', $prepared['messages'][2]['markdown']);
        $this->assertStringNotContainsString('secret file contents', $prepared['messages'][2]['markdown']);
        $this->assertStringContainsString('secret file contents', $prepared['messages'][2]['content'][0]['content']);
    }

    public function test_token_usage_builder_includes_subagent_usage_and_savings(): void {
        $method = new \ReflectionMethod($this->conversations, 'build_token_usage_from_messages');
        $method->setAccessible(true);

        $usage = $method->invoke($this->conversations, [
            [
                'role' => 'assistant',
                'content' => null,
                '_usage' => [
                    'source' => 'provider',
                    'input_tokens' => 10,
                    'output_tokens' => 2,
                    'total_tokens' => 12,
                ],
                '_subagent_usage' => [
                    'source' => 'provider',
                    'input_tokens' => 30,
                    'output_tokens' => 8,
                    'total_tokens' => 38,
                ],
            ],
            [
                'role' => 'tool',
                'content' => '{"summary":"short"}',
            ],
            [
                'role' => 'assistant',
                'content' => 'Done.',
                '_usage' => [
                    'source' => 'provider',
                    'input_tokens' => 20,
                    'output_tokens' => 4,
                    'total_tokens' => 24,
                ],
            ],
        ]);

        $this->assertSame(60, $usage['input_tokens']);
        $this->assertSame(14, $usage['output_tokens']);
        $this->assertSame(74, $usage['total_tokens']);
        $this->assertSame(30, $usage['subagent_input_tokens']);
        $this->assertSame(8, $usage['subagent_output_tokens']);
        $this->assertSame(38, $usage['subagent_total_tokens']);
        $this->assertSame(38, $usage['subagent_saved_tokens']);
        $this->assertSame('provider', $usage['subagent_source']);
    }

    private function sampleConversation(): array {
        return [
            'id' => 123,
            'title' => 'Test Conversation',
            'summary' => 'Short summary.',
            'messages' => [
                [
                    'role' => 'user',
                    'content' => "Please inspect this.\n\n# Export Heading\n\nUse **bold**, *emphasis*, `inline`, and [docs](https://example.com/docs).\n\n```php\necho \"safe\";\n```",
                ],
                [
                    'role' => 'assistant',
                    'content' => [
                        ['type' => 'text', 'text' => 'I will check the file.'],
                        ['type' => 'tool_use', 'id' => 'toolu_01', 'name' => 'read_file', 'input' => ['path' => 'plugin.php']],
                    ],
                ],
                [
                    'role' => 'user',
                    'content' => [
                        [
                            'type' => 'tool_result',
                            'tool_use_id' => 'toolu_01',
                            'content' => '{"path":"plugin.php","content":"secret file contents"}',
                        ],
                    ],
                ],
            ],
            'message_count' => 3,
            'provider' => 'openai',
            'model' => 'gpt-test',
            'system_prompt' => 'Stored system prompt.',
            'created' => '2026-05-13 10:00:00',
            'modified' => '2026-05-13 10:05:00',
            'author_id' => 1,
            'author_display_name' => 'Ada Lovelace',
        ];
    }

    public static function exportSampleEpub($result, array $conversation, array $format): array {
        return [
            'filename' => 'conversation.' . $format['extension'],
            'mime' => $format['mime'],
            'content' => 'EPUB: ' . $conversation['title'],
        ];
    }
}
