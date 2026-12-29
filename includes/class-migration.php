<?php
namespace AI_Assistant;

if (!defined('ABSPATH')) {
    exit;
}

/**
 * Versioned plugin upgrades, tracked per site.
 */
class Migration {
    public static function run(): void {
        $previous_version = (string) get_option('ai_assistant_plugin_version', '0');
        if (version_compare($previous_version, AI_ASSISTANT_VERSION, '>=')) {
            return;
        }

        if (version_compare($previous_version, '1.2.0', '<')) {
            self::rename_page_snippet_setting();
        }

        update_option('ai_assistant_plugin_version', AI_ASSISTANT_VERSION);
    }

    private static function rename_page_snippet_setting(): void {
        $enabled = get_option('ai_assistant_enabled_tools', null);
        if (is_array($enabled) && in_array('get_page_html', $enabled, true)) {
            $enabled = array_map(static fn($tool) => $tool === 'get_page_html' ? 'get_page_snippet' : $tool, $enabled);
            update_option('ai_assistant_enabled_tools', array_values(array_unique($enabled)));
        }
    }
}
