# AI Assistant

An AI-powered chat interface for WordPress. Bring your own API key or connect to a local LLM.

[Try AI Assistant in WordPress Playground](https://playground.wordpress.net/?blueprint-url=https://raw.githubusercontent.com/akirk/ai-assistant/main/blueprint.json) · [Try it with demo conversations](https://playground.wordpress.net/?blueprint-url=https://raw.githubusercontent.com/akirk/ai-assistant/main/demo.json)

[Try it in OpenStation](https://playground.wordpress.net/?blueprint-url=https://raw.githubusercontent.com/akirk/ai-assistant/main/blueprint-openstation.json) — the same app opened in desktop mode with the [OpenStation](https://github.com/WordPress/openstation) plugin.

## Screenshots

#### "Old Style"

![Screenshot Old Style](screenshot.png)

#### Floating Button style

![Screenshot Floating Button Style](screenshot-floating-button.png)

## Chat commands

Start typing `/` to open the command popover, or `/theme` to browse the available themes. Use `/theme sidebar`, `/theme floating-button`, or `/theme admin-classic` to change your personal theme, or `/theme default` to follow the site default. Switching themes saves the conversation and reloads the page. Commands run locally without contacting the AI provider.

## Features

- **Assistant Themes**: Choose Admin Classic, Floating Button, or Sidebar in the assistant settings. Users can override the site default in their WordPress profile. Quick theme-switch links update only your own preference. Sidebar docks the chat on the right, leaving room for your page on wide screens and using the full width on phones.
- **Multiple LLM Providers**: Anthropic (Claude), OpenAI, and local models via Ollama/LM Studio. GPT-5.6 and GPT-6 families use OpenAI’s Responses API with reasoning and tools; older OpenAI models and local servers retain Chat Completions support.
- **Tool System**: Execute PHP, read/write/edit files, query the database, manage plugins and themes
- **Git-Compatible Change Tracking**: All AI modifications are tracked using a git-compatible structure in `wp-content`
- **Revert & Reapply**: Undo any AI change and optionally reapply it later
- **Patch Export/Import**: Download changes as `.patch` files or apply patches from elsewhere
- **Portable History**: Download your Playground zip with full git history intact for local git operations
- **Conversation History**: Persistent storage with automatic summarization and context budgeting
- **Streaming Responses**: Real-time output as the AI generates responses
- **Settings Persistence**: Configuration stored in localStorage, surviving Playground restarts

## Requirements

- WordPress 6.0+
- PHP 7.4+
- An API key for Anthropic or OpenAI, or a locally running Ollama/LM Studio instance

## Installation

1. Upload the plugin to `/wp-content/plugins/ai-assistant`
2. Activate through the Plugins menu
3. Connect a provider in Settings > Connectors when available, or enter your API key in Settings > AI Assistant. Choose a model in AI Assistant.

## Configuration

AI Assistant needs an AI provider: either a cloud API key with available API credit, or a local model running in Ollama/LM Studio.

**Your subscription may already include API credits.** Eligible ChatGPT Pro/Business and Claude Max/Ultra/Team subscriptions include API credits. Check [OpenAI eligibility and activation](https://developers.openai.com/api/docs/guides/chatgpt-api-credits) or [Claude eligibility and activation](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers) for current allowances and terms.

1. Claim the credits by linking your subscription to an API organization, or add paid API credit with your provider.
2. Create an API key in that organization on the [OpenAI API platform](https://platform.openai.com/api-keys) or [Claude Console](https://platform.claude.com/settings/keys).
3. Add the key for the matching provider in **Settings > Connectors** when available, or **Settings > AI Assistant**, then choose a model in AI Assistant.

A subscription alone does not connect AI Assistant automatically; requests use the API balance of the organization associated with your key.

**Local AI is a privacy-friendly, free alternative:** run models on your own device without sending your prompts to a cloud AI provider. Install [Ollama](https://ollama.com/) or [LM Studio](https://lmstudio.ai/), start its server, and load a model on the device where you use your browser; no API key is needed. With WordPress Connectors, AI Assistant checks LM Studio (localhost:1234) and Ollama (localhost:11434) directly from your browser; no local provider plugin is required. Reorder their cards alongside cloud connections and choose a model. The LM Studio card shows **Load model** when the selection is not loaded; loading it unloads other LLMs first. Existing local provider plugins supply their configured endpoints and are merged with matching detected connections. Enable browser access/CORS in your local server.

Go to **Settings > AI Assistant** to configure:

- **Provider**: Choose between Anthropic, OpenAI, or Local (Ollama/LM Studio)
- **Model**: Select which model to use
- **API Keys**: Enter your provider API keys
- **Anthropic Prompt Caching**: Optionally enable Anthropic prompt caching when you frequently use Anthropic with long prompts. It is off by default because cache writes can cost more.
- **Local Endpoint**: Configure Ollama/LM Studio endpoint (default: `http://localhost:11434`)
- **Disable thinking**: Available inside each reachable LM Studio provider card (or beside a detected LM Studio endpoint in legacy settings). Stored per endpoint in your browser; sends `reasoning_effort: "none"` for chat, summaries, and delegated tasks to that server. Requires a server version and model that support disabling reasoning.
- **LM Studio context**: The model dropdown shows the configured context and theoretical maximum from LM Studio's `/api/v1/models`, for example `Qwen (context: 32k loaded, 256k supported)` (1k = 1,024 tokens). Missing context metadata is never replaced with the theoretical maximum. These are context capacities, not remaining free tokens, and do not change the assistant's compaction thresholds.

## Usage

The AI Assistant panel appears in the WordPress admin screen meta area (alongside Help and Screen Options). Click to expand and start chatting.

### Available Tools

| Tool | Description |
|------|-------------|
| `read_file` | Read file contents from wp-content, with offset chunks and targeted search windows |
| `write_file` | Create new files (use `edit_file` for modifications) |
| `edit_file` | Edit existing files via search/replace operations |
| `delete_file` | Delete files |
| `find` | Find files by path/glob or search content; `mode=paths` returns matching file paths without snippets |
| `run_php` | Execute PHP code in the WordPress environment |
| `environment_info` | Get active plugins with titles/descriptions, themes, WP/PHP versions |
| `db_query` | Execute SELECT/DESCRIBE/SHOW queries on the database |
| `install_plugin` | Install a plugin from WordPress.org |
| `ability` | List, inspect, or execute WordPress abilities (plugin-exposed actions) |
| `navigate` | Suggest a clickable link to a URL within the site |
| `get_page_snippet` | Get cleaned HTML, or visible text with link destinations using `only_text: true`. Set `max_elements: 1` for the first visible match. Previews include truncation details; use `inspect_tool_result` to read full cached content and omitted matches. |
| `pick_image` | Ask the user to choose or upload an image |
| `skill` | Load skill documents with specialized WordPress knowledge |
| `summarize_conversation` | Generate a summary of the current conversation |
| `inspect_tool_result` | Inspect a narrow slice of a cached large tool result |

Filesystem tools (`read_file`, `write_file`, `edit_file`, `delete_file`, and `find`) use a direct plugin endpoint with a signed token, so they can still run if a previous file edit causes WordPress to fatal during bootstrap. WordPress-backed tools still use AJAX because they need a loaded WordPress environment.

### Context and Token Management

The assistant keeps long sessions usable by controlling what gets sent to the LLM provider. These safeguards run locally in the browser and WordPress install; the plugin does not send telemetry or diagnostics to a central service.

- **Tool result compaction**: Oversized tool results are compacted before provider requests and before conversation saves. Large strings are truncated with metadata that tells the model what was omitted.
- **Duplicate string removal**: If a tool result repeats the same large payload in multiple fields, such as both `content` and `html`, later duplicates are replaced with a short pointer to the first copy.
- **Stale large-result pruning**: Once the assistant has already responded to a compacted or oversized tool result, that older resolved tool-call/result pair is omitted from future provider requests. Small full results, such as skill documents, ability schemas, and concise errors, are kept as useful working context.
- **Recent `read_file` working set**: Chunked file reads are keyed by normalized `path` plus the requested window (`offset`/`max_length`) or search window (`search`, `occurrence`, `before_lines`, `after_lines`). Provider requests keep the latest distinct `read_file` windows together, default 8 via `ai_assistant_stale_read_file_result_keep_limit`, so the model does not alternate between re-reading already-read chunks while older duplicate windows can still be pruned. Successful `write_file`, `delete_file`, and non-empty `edit_file` mutations invalidate same-path read windows.
- **Inspectable large results**: Raw tool results are cached in the active browser session. If the provider-safe result was compacted, the model can call `inspect_tool_result` with the previous `tool_use_id`, a JSON path, and either a search window or offset chunk. This lets it recover exact details without putting the entire payload back into the prompt.
- **Targeted file reads**: `read_file` supports `offset`/`max_length` for chunks and `search` with `before_lines`/`after_lines`/`occurrence` for function-sized inspection. The file-editing prompt tells the model to re-read the exact current range before editing when the current content is not already in the active turn.
- **Request budgeting**: Before each provider call, messages are compacted and older history can be trimmed if the serialized request still exceeds the configured local budget.
- **One-shot stricter retry**: If a provider rejects a request with a context, prompt-length, input-token, or input-token rate-limit error, the assistant rebuilds the same request with stricter local compaction and retries once.
- **Prompt cache accounting**: Provider-reported cache reads and cache writes are shown separately when available. OpenAI prompt cache routing is used automatically; Anthropic prompt caching must be enabled in settings.

The raw inspect cache is intentionally not part of the saved conversation payload. It is available for the active browser runtime and disappears after reload, which keeps very large private tool output out of long-term conversation storage and out of future provider prompts.

See [Working with local LLMs](docs/working-with-local-llms.md) for loaded-context budgeting, focused retrieval, compaction, and practical limits.

### Tool Permissions for Local LLMs

Local LLMs (Ollama, LM Studio) and cloud providers receive the same enabled tool set. Use **Settings → AI Assistant → Tool Permissions** to choose which tools are available. Smaller local models usually behave best with a narrower enabled set, especially fewer write/code-execution tools.

### Auto-approve

Enable Auto-approve to skip confirmation dialogs for tool execution. It starts enabled by default on `my.wordpress.net` and disabled elsewhere. Use with caution.

### Conversation Exports

Conversations retain the latest chat request JSON after provider formatting and context compaction, with its provider and timestamp. Each request replaces the previous snapshot, including retries. JSON exports include it as `last_provider_request` (`json` holds the exact request body); title and summary generation do not replace it. HTTP headers and authentication credentials are not captured.

Use the export button in a conversation to download the current chat. Built-in formats are Markdown, HTML, and JSON, all registered through the same export filter API that other plugins use. The export dropdown also includes an "Include tool calls" checkbox for generating a fuller technical transcript.

Other plugins can add formats with `ai_assistant_conversation_export_formats` and generate content with `ai_assistant_conversation_export_{$format}`. This supports binary formats such as EPUB because the export filter runs server-side and controls the MIME type, extension, filename, and content.

```php
add_filter('ai_assistant_conversation_export_formats', function($formats) {
    $formats['epub'] = [
        'label' => __('EPUB', 'my-plugin'),
        'description' => __('E-reader friendly conversation export.', 'my-plugin'),
        'extension' => 'epub',
        'mime' => 'application/epub+zip',
    ];

    return $formats;
});

add_filter('ai_assistant_conversation_export_epub', 'my_plugin_export_ai_conversation_epub', 10, 3);

function my_plugin_export_ai_conversation_epub($result, array $conversation, array $format) {
    return [
        'filename' => sanitize_file_name($conversation['title']) . '.epub',
        'mime' => 'application/epub+zip',
        'content' => My_Plugin_Epub_Builder::from_ai_conversation($conversation),
    ];
}
```

## AI Changes

Find this under **Tools > AI Changes**. Every file the AI creates or modifies is tracked using a git-compatible structure stored in `wp-content/.git`.

- **View diffs**: Click any file to see exactly what changed
- **Commit history**: Browse individual commits with expandable diffs
- **Combine commits**: Squash adjacent AI commits into one history entry
- **Checkout**: Check out a previous commit to test that state; new AI changes continue from the checked-out commit
- **Revert**: Restore any file to its original state
- **Reapply**: Re-apply previously reverted changes
- **Export**: Select files and download a unified `.patch` file
- **Import**: Apply patch files to your installation
- **PHP Linting**: Automatic syntax checking for PHP files
- **Git-compatible**: Download your Playground zip and use standard git commands locally
- **Plugin ZIP downloads**: Modified plugins get a "Download ZIP" link on the Plugins page

### Using Git Locally

When you download your Playground as a ZIP, the `wp-content` folder contains a full git repository with two branches:

- **main**: The original state before AI modifications
- **ai-changes**: Each AI modification as a separate commit with a descriptive message

Each file change creates its own commit with a message describing why the change was made (e.g., "Add form validation", "Fix login redirect bug"). To explore:

```bash
cd wp-content
git log --oneline ai-changes   # See all AI commits
git diff main..ai-changes      # See all changes at once
git show <commit-sha>          # Inspect a specific change
```

This makes it safe to experiment—you can always undo what the AI did.

### Recovery Mode Integration

If the AI writes code that breaks WordPress (e.g., a PHP syntax error), the assistant detects consecutive failed requests and warns you that something is wrong—while the current page still works.

To recover:

1. Click the grid icon in the Playground top bar
2. Select **Recovery Mode** to boot into troubleshooting mode
3. Activate the AI Assistant plugin and go to **Tools → AI Changes**
4. Revert the problematic changes

The recovery screen highlights recently modified plugins to help identify the culprit.

## Plugin Integration

Other plugins can expose their functionality to the AI by registering **WordPress Abilities**. See the [WordPress Abilities API handbook](https://developer.wordpress.org/apis/abilities-api/) for the core API, and [docs/plugin-integration.md](docs/plugin-integration.md) for AI Assistant-specific hooks and guidance.

For best results, expose focused abilities with clear input/output schemas instead of requiring the AI to infer database structure or call plugin internals. Register `ai_assistant_ability_domains` keywords so the assistant considers your plugin's abilities specifically for relevant user requests. If your plugin works with images, prefer accepting a Media Library attachment ID when a local asset is required. The assistant can ask the user to choose or drop an image with `pick_image`, which uploads selected files from the browser and returns `attachment_id`, local `url`, attribution, and source metadata. If browser download or Media Library upload fails for a search result, the picker offers the remote image URL as a fallback.

Plugins can add contextual first-message tips with `ai_assistant_welcome_tips`. The returned array is keyed by first URL path component, with one or more tips for each route. Use tips to suggest natural next actions inside the welcome message on plugin-specific screens, and leave detailed behavior to ability descriptions and instructions.

Plugins with browser UI can also register JavaScript callbacks for completed tool calls. For example, a page script can listen for its own `ability` execution and refresh visible UI after the server-side ability succeeds.

### File Access for Outside Agents

The assistant's file tools can also be offered to agents running outside WordPress, such as Claude Code or claude.ai. **Settings → AI Assistant → Tool Permissions** shows an **Expose as ability** switch next to each file tool in the File Reading and File Writing groups. Switched-on tools are registered as WordPress abilities (nothing is registered while all switches are off):

- `ai/read-file`, `ai/find` (read-only; `find` covers `list_directory`, `search_files` and `search_content`)
- `ai/write-file`, `ai/edit-file`, `ai/delete-file` (destructive)

Agents reach them through the core Abilities REST API (`wp-abilities/v1`, for example with an application password) or, with an MCP server plugin such as [MCP Adapter](https://github.com/WordPress/mcp-adapter) active, as MCP tools.

Exposure never exceeds the local tool permissions: a tool has to be enabled before it can be exposed, and each ability checks the connected user's tool capability, so read-only users only get the read-only abilities. Together with `ai/create-wp-app` and `ai/convert-to-wp-app`, an outside agent can scaffold a plugin and then edit it, or hand over an app it already built: `ai/convert-to-wp-app` takes a complete `index.html` plus any referenced files inline (binary files as `{"base64": ...}`) and turns them into a self-contained WpApp plugin with its own URL, the same conversion [convert-to-wp-app](https://github.com/akirk/convert-to-wp-app) does for git checkouts. Relative asset URLs are rewritten, CDN URLs stay as they are, and bundler development entries (`/src/main.tsx`) are rejected with a hint to build first. Every call goes through the same wp-content sandbox, PHP syntax check and AI Changes tracking as the in-browser tools. The in-browser assistant does not list these abilities; it keeps using its own file tools. Unlike the in-browser tools there is no emergency recovery for outside agents: a plugin fatal also takes the REST API down, so a broken active plugin has to be fixed from the Plugins screen, the AI Changes screen or FTP.

The File Writing group also shows which plugins and themes the web server user cannot write to, for example because they are owned by a different system user. While a writing tool is exposed, the same check runs in Site Health.

### Tool Extension Hooks

High-risk development tools are registered through hooks so they can later move into a companion plugin. The optional `dev-tools.php` module currently adds file mutation, plugin installation, and raw PHP execution with:

- `ai_assistant_tool_definitions`
- `ai_assistant_tool_meta`
- `ai_assistant_client_tool_definitions`
- `ai_assistant_file_endpoint_tools`
- `ai_assistant_execute_tool`
- `ai_assistant_system_prompt`

The bundled dev tools module is loaded by an optional `require_once` in `ai-assistant.php`; comment out that include to disable it, or move the module into a companion plugin that includes the file. Tool modules register their schemas, metadata, endpoint routing, and execution handlers directly through the filters above.

Core keeps the read-only/context tools and permission UI; extensions provide their own schemas, metadata, endpoint routing, and execution handlers.

## Development

To run the plugin locally using WordPress Playground:

```bash
npx @wp-playground/cli server --auto-mount
```

This starts a local WordPress Playground instance and automatically mounts the plugin directory, so any changes you make to the source files are reflected immediately.

## License

GPL-2.0-or-later. See [LICENSE](LICENSE) for details.
