<?php
/**
 * Plugin Name: AI Assistant Conversation User Switcher
 * Description: Enables the conversation author selector for the alex administrator.
 *
 * Copy this file into wp-content/mu-plugins/ to enable it.
 */

if (!defined('ABSPATH')) {
    exit;
}

add_filter('ai_assistant_conversations_user_switcher_enabled', function ($enabled) {
    return current_user_can('manage_options') && wp_get_current_user()->user_login === 'alex';
});
