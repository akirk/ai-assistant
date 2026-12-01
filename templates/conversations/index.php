<?php
if (!defined('ABSPATH')) {
    exit;
}

$conversation_id = \AI_Assistant\Conversations_App::get_request_conversation_id();
?><!doctype html>
<html <?php echo function_exists('wp_app_language_attributes') ? wp_app_language_attributes() : ''; ?>>
<head>
    <meta charset="<?php echo esc_attr(get_bloginfo('charset')); ?>">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title><?php echo esc_html(function_exists('wp_app_get_title') ? wp_app_get_title(__('AI Assistant', 'ai-assistant')) : __('AI Assistant', 'ai-assistant')); ?></title>
    <?php if (function_exists('wp_app_head')) { wp_app_head(); } ?>
</head>
<body <?php body_class('wp-app-body ai-assistant-app-body'); ?>>
    <?php if (function_exists('wp_app_body_open')) { wp_app_body_open(); } ?>

    <?php
    \AI_Assistant\Conversations_App::render_chat_shell([
        'conversation_id' => $conversation_id,
        // MU plugins can opt administrators into the conversation author selector.
        'enable_user_switcher' => current_user_can('manage_options') && (bool) apply_filters('ai_assistant_conversations_user_switcher_enabled', false),
        'container_class' => 'ai-assistant-page ai-assistant-app-page',
    ]);
    ?>

    <?php if (function_exists('wp_app_body_close')) { wp_app_body_close(); } ?>
</body>
</html>
