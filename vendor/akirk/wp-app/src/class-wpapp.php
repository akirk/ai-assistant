<?php

namespace WpApp;

if ( class_exists( 'WpApp\WpApp' ) ) {
    return;
}

/**
 * Main WpApp class that coordinates all components
 */
class WpApp {
    private $router;
    private $app_url = '';
    private $masterbar;
    private $template_directory;
    private $initialized         = false;
    private $required_capability = null;
    private $custom_roles        = [];
    private $app_name            = null;
    private $app_name_textdomain = null;
    private $launcher            = true;
    private $app_icon            = null;
    private $app_icon_background = null;
    private $app_icon_color      = null;
    private $app_icon_shadow     = null;
    private $pwa_config          = null;
    private $wp_app_requirement  = null;
    private $themes;
    private $reporting_id = null;

    public function __construct( $template_directory = '', $url_path = 'app', $config = [] ) {
        // Handle legacy parameter style
        if ( is_array( $url_path ) ) {
            $config   = $url_path;
            $url_path = $config['url_path'] ?? 'app';
        }

        $this->template_directory = $template_directory;
        $this->router             = new Router( $template_directory, $url_path );
        $this->masterbar          = new Masterbar( $url_path, $this );
        $this->themes             = new Themes( $url_path, $template_directory, $this->masterbar );
        $this->router->set_template_directories_provider( [ $this->themes, 'get_template_directories' ] );

        // Apply configuration
        $this->apply_config( $config );

        // Ensure functions are loaded
        $this->load_functions();
    }

    /**
     * Apply configuration array
     */
    private function apply_config( $config ) {

        if ( isset( $config['reporting_id'] ) ) {
            $this->reporting_id = (string) $config['reporting_id'];
        }

        // Masterbar configuration
        if ( isset( $config['show_masterbar_for_anonymous'] ) ) {
            $this->masterbar->show_for_anonymous( $config['show_masterbar_for_anonymous'] );
        }

        if ( isset( $config['show_wp_logo'] ) ) {
            $this->masterbar->show_wp_logo( $config['show_wp_logo'] );
        }

        if ( isset( $config['show_site_name'] ) ) {
            $this->masterbar->show_site_name( $config['show_site_name'] );
        }

        if ( isset( $config['admin_bar_app_link'] ) ) {
            $this->masterbar->admin_bar_app_link( $config['admin_bar_app_link'] );
        }

        // Access control configuration.
        // require_capability (or its alias minimal_capability) always wins:
        // any capability check implies a logged-in user. require_login only
        // decides between 'read' (logged in) and no requirement (public) when
        // no explicit capability is configured. It defaults to true.
        $capability = null;
        if ( isset( $config['require_capability'] ) ) {
            $capability = $config['require_capability'];
        } elseif ( isset( $config['minimal_capability'] ) ) {
            $capability = $config['minimal_capability'];
        }

        if ( $capability ) {
            $this->require_capability( $capability );
        } elseif ( ! isset( $config['require_login'] ) || $config['require_login'] ) {
            $this->require_capability( 'read' );
        }

        // Post types and taxonomies the app owns: REST reads are gated with the
        // app's capability (or a per-type one), and launchers treat them as
        // the app's content.
        if ( class_exists( __NAMESPACE__ . '\\Rest\\Access' ) ) {
            foreach ( self::normalize_owned_types( $config['post_types'] ?? [], $this->required_capability ) as $post_type => $cap ) {
                Rest\Access::protect_post_type( $post_type, $cap );
            }
            foreach ( self::normalize_owned_types( $config['taxonomies'] ?? [], $this->required_capability ) as $taxonomy => $cap ) {
                Rest\Access::protect_taxonomy( $taxonomy, $cap );
            }
        }

        // Clear admin bar if requested
        if ( isset( $config['clear_admin_bar'] ) && $config['clear_admin_bar'] ) {
            $this->clear_admin_bar();
        }

        $this->app_url = ! empty( $config['app_url'] ) && is_string( $config['app_url'] )
            ? $config['app_url']
            : Settings::get_plugin_url( $this->template_directory );
        if ( '' !== $this->app_url ) {
            $this->router->enable_login_context( [ $this, 'render_login_landing' ] );
            add_action( 'login_form_login', [ $this, 'register_login_intro' ] );
        }

        // Custom app name
        if ( isset( $config['app_name'] ) ) {
            $this->app_name = $config['app_name'];
        }

        if ( isset( $config['app_name_textdomain'] ) ) {
            $this->app_name_textdomain = $config['app_name_textdomain'];
        }

        // Launcher integration (My Apps + OpenStation).
        // my_apps / my_apps_icon are the pre-OpenStation names of the same options.
        if ( isset( $config['launcher'] ) ) {
            $this->launcher = $config['launcher'];
        } elseif ( isset( $config['my_apps'] ) ) {
            $this->launcher = $config['my_apps'];
        }

        if ( isset( $config['app_icon'] ) ) {
            $this->app_icon = $config['app_icon'];
        } elseif ( isset( $config['my_apps_icon'] ) ) {
            $this->app_icon = $config['my_apps_icon'];
        }

        // Tile styling for Dashicon, emoji and letter icons.
        if ( isset( $config['app_icon_background'] ) ) {
            $this->app_icon_background = $config['app_icon_background'];
        }
        if ( isset( $config['app_icon_color'] ) ) {
            $this->app_icon_color = $config['app_icon_color'];
        }
        if ( isset( $config['app_icon_shadow'] ) ) {
            $this->app_icon_shadow = $config['app_icon_shadow'];
        }

        if ( isset( $config['pwa'] ) && false !== $config['pwa'] ) {
            $this->enable_pwa( is_array( $config['pwa'] ) ? $config['pwa'] : [] );
        }

        if ( isset( $config['wp_app_requirement'] ) ) {
            $this->wp_app_requirement = (string) $config['wp_app_requirement'];
        }
    }

    /**
     * Normalize the post_types / taxonomies config into key => capability.
     *
     * Accepts a list of keys (`[ 'book' ]`), which use the app's capability,
     * or a map (`[ 'book' => 'edit_posts' ]`) with a capability per key.
     *
     * @param mixed       $types      Config value.
     * @param string|null $capability The app's capability, or null for login only.
     * @return array<string,string|null>
     */
    private static function normalize_owned_types( $types, $capability ) {
        $normalized = [];
        foreach ( (array) $types as $key => $value ) {
            if ( is_int( $key ) ) {
                if ( is_string( $value ) && '' !== $value ) {
                    $normalized[ $value ] = $capability ? $capability : null;
                }
            } elseif ( is_string( $key ) && '' !== $key ) {
                $normalized[ $key ] = is_string( $value ) && '' !== $value ? $value : null;
            }
        }
        return $normalized;
    }

    /**
     * Load WpApp functions if they don't exist
     */
    private function load_functions() {
        if ( ! function_exists( 'wp_app_head' ) ) {
            require_once __DIR__ . '/functions.php';
        }

        // Don't load polyfills here - they will be loaded later if needed
        // This prevents them from overriding WordPress functions that load after this
    }

    /**
     * Initialize the WpApp (call this in your plugin/theme activation)
     */
    public function init() {
        if ( $this->initialized ) {
            return;
        }

        // Disable emoji to img conversion (renders huge SVGs otherwise)
        remove_action( 'wp_head', 'print_emoji_detection_script', 7 );

        // Set up defaults automatically
        $this->setup_defaults();

        // Enable masterbar by default
        $this->masterbar->auto_render();

        // Hook into WordPress activation
        // Rebuild only after other plugins have registered their routes.
        add_action( 'wp_loaded', [ $this, 'on_wp_loaded' ], 999 );

        // Register with My Apps plugin if enabled
        if ( $this->launcher !== false ) {
            add_filter( 'my_apps_plugins', [ $this, 'register_my_apps' ] );
        }

        $this->register_app_metadata();
        add_action( 'init', [ $this, 'apply_init_filter' ] );

        $this->initialized = true;

        do_action( 'wp_app_initialized', $this );
    }

    /**
     * Apply the app-specific init filter, then refresh metadata.
     */
    public function apply_init_filter() {
        apply_filters( $this->get_init_filter_name(), $this );
        $this->register_app_metadata();
    }

    /**
     * Get the app-specific WordPress init filter name.
     *
     * @return string Filter name.
     */
    public function get_init_filter_name() {
        return 'wp_app_init_' . $this->get_hook_suffix();
    }

    /**
     * Get the app path.
     *
     * @return string App path.
     */
    public function get_app_path() {
        return $this->router->get_app_path();
    }

    /**
     * Get a normalized app path for hook names.
     *
     * @return string Hook suffix.
     */
    private function get_hook_suffix() {
        $suffix = str_replace( '/', '_', trim( $this->get_app_path(), '/' ) );

        if ( function_exists( 'sanitize_key' ) ) {
            return sanitize_key( $suffix );
        }

        return strtolower( preg_replace( '/[^a-zA-Z0-9_\-]/', '', $suffix ) );
    }

    /**
     * Set up sensible defaults automatically
     */
    private function setup_defaults() {
        // Always create a route for the app home page
        $this->route( '' ); // -> index.php

        // Note: Main app menu item is now automatically added by masterbar
    }

    /**
     * Get a friendly name for the app based on the path
     */
    public function get_app_name() {
        if ( $this->app_name !== null ) {
            if ( $this->app_name_textdomain && function_exists( 'translate' ) && function_exists( 'did_action' ) && did_action( 'init' ) ) {
                // phpcs:ignore WordPress.WP.I18n.LowLevelTranslationFunction, WordPress.WP.I18n.NonSingularStringLiteralText, WordPress.WP.I18n.NonSingularStringLiteralDomain -- App names can come from plugin headers and are translated lazily using the configured plugin textdomain.
                $translated = translate( $this->app_name, $this->app_name_textdomain );

                if ( is_string( $translated ) && '' !== trim( $translated ) ) {
                    return $translated;
                }
            }

            return $this->app_name;
        }

        $app_path = $this->router->get_app_path();

        // Convert app-path to "App Path"
        $name = str_replace( [ '-', '_' ], ' ', $app_path );
        $name = ucwords( $name );

        return $name;
    }

    /**
     * Set a custom display name for the app.
     *
     * @param string $app_name App display name.
     */
    public function set_app_name( $app_name ) {
        $this->app_name = $app_name;
    }

    /**
     * Register display metadata for this app.
     */
    private function register_app_metadata() {
        \WpApp\Registry::register_app_metadata(
            $this->router->get_app_path(),
            array_merge(
                [
                    'name'           => $this->get_launcher_name(),
                    'reporting_id'   => $this->get_reporting_id(),
                    'url'            => home_url( '/' . $this->router->get_app_path() . '/' ),
                    'launcher'       => $this->launcher,
                    'wp_app_package' => [
                        'expected'        => $this->get_wp_app_requirement(),
                        'expected_source' => $this->get_wp_app_requirement_source(),
                        'loaded'          => self::get_loaded_wp_app_package(),
                    ],
                ],
                $this->get_my_apps_icon_data()
            )
        );
    }

    /** Stable catalog slug, independent of the app's local route and display name. */
    private function get_reporting_id() {
        if ( null !== $this->reporting_id ) {
            return $this->reporting_id;
        }
        $composer = $this->get_consumer_composer_json();
        $path     = $composer['path'] ?? $this->template_directory;
        $root     = defined( 'WP_PLUGIN_DIR' ) ? rtrim( str_replace( '\\', '/', WP_PLUGIN_DIR ), '/' ) . '/' : '';
        $path     = str_replace( '\\', '/', $path );
        if ( $root && 0 === strpos( $path, $root ) ) {
            return explode( '/', substr( $path, strlen( $root ) ) )[0];
        }
        return '';
    }

    /**
     * Get the wp-app version constraint expected by the consuming plugin.
     *
     * @return string|null Version constraint, or null when it cannot be detected.
     */
    private function get_wp_app_requirement() {
        if ( null !== $this->wp_app_requirement ) {
            return $this->wp_app_requirement;
        }

        $composer = $this->get_consumer_composer_json();

        if ( empty( $composer['data'] ) || ! is_array( $composer['data'] ) ) {
            return null;
        }

        foreach ( [ 'require', 'require-dev' ] as $section ) {
            if ( isset( $composer['data'][ $section ]['akirk/wp-app'] ) && is_string( $composer['data'][ $section ]['akirk/wp-app'] ) ) {
                return $composer['data'][ $section ]['akirk/wp-app'];
            }
        }

        return null;
    }

    /**
     * Get where the consuming plugin's wp-app version constraint was detected.
     *
     * @return string|null Path to composer.json, or null when unknown or explicitly configured.
     */
    private function get_wp_app_requirement_source() {
        if ( null !== $this->wp_app_requirement ) {
            return null;
        }

        $composer = $this->get_consumer_composer_json();

        return isset( $composer['path'] ) ? $composer['path'] : null;
    }

    /**
     * Find and decode the nearest consumer composer.json for this app.
     *
     * @return array|null Composer data and path, or null when unavailable.
     */
    private function get_consumer_composer_json() {
        $directory = $this->template_directory;

        if ( '' === $directory ) {
            return null;
        }

        $directory = is_dir( $directory ) ? $directory : dirname( $directory );
        $directory = realpath( $directory );

        if ( ! $directory ) {
            return null;
        }

        $loaded_package_dir = realpath( dirname( __DIR__ ) );

        while ( $directory && dirname( $directory ) !== $directory ) {
            if ( $loaded_package_dir && 0 === strpos( $directory, $loaded_package_dir ) ) {
                return null;
            }

            $path = $directory . DIRECTORY_SEPARATOR . 'composer.json';

            if ( is_readable( $path ) ) {
                // phpcs:ignore WordPress.WP.AlternativeFunctions.file_get_contents_file_get_contents -- Reading a local composer.json file.
                $data = json_decode( file_get_contents( $path ), true );

                if ( is_array( $data ) ) {
                    return [
                        'path' => $path,
                        'data' => $data,
                    ];
                }
            }

            if ( defined( 'WP_CONTENT_DIR' ) && self::normalize_path( $directory ) === self::normalize_path( WP_CONTENT_DIR ) ) {
                break;
            }

            $directory = dirname( $directory );
        }

        return null;
    }

    /**
     * Describe the wp-app copy that is actually running.
     *
     * Several plugins can each bundle wp-app; the first Composer autoloader
     * to run wins and every later copy is skipped by the class/function
     * guards. Composer\InstalledVersions is unreliable here: each plugin's
     * autoloader reloads it, so it reports the last plugin's copy, not the
     * loaded one. The path of this very file and WP_APP_VERSION (defined by
     * the first functions.php to load) are the only truthful sources.
     *
     * @return array{name:string,version:string|null,path:string}
     */
    private static function get_loaded_wp_app_package() {
        $path    = self::normalize_path( dirname( __DIR__ ) );
        $version = defined( 'WP_APP_VERSION' ) ? (string) WP_APP_VERSION : null;

        if ( null === $version && is_readable( $path . '/composer.json' ) ) {
            // phpcs:ignore WordPress.WP.AlternativeFunctions.file_get_contents_file_get_contents -- Reading the local loaded package composer.json file.
            $data = json_decode( file_get_contents( $path . '/composer.json' ), true );

            if ( is_array( $data ) && isset( $data['version'] ) && is_string( $data['version'] ) ) {
                $version = $data['version'];
            }
        }

        return [
            'name'    => 'akirk/wp-app',
            'version' => $version,
            'path'    => $path ? $path : dirname( __DIR__ ),
        ];
    }

    /**
     * Normalize a filesystem path without requiring WordPress helpers.
     *
     * @param string $path Path.
     * @return string Normalized path.
     */
    private static function normalize_path( $path ) {
        $path     = str_replace( '\\', '/', (string) $path );
        $prefix   = '';
        $segments = [];

        if ( preg_match( '#^[a-zA-Z]:/#', $path, $matches ) ) {
            $prefix = $matches[0];
            $path   = substr( $path, strlen( $prefix ) );
        } elseif ( 0 === strpos( $path, '/' ) ) {
            $prefix = '/';
            $path   = ltrim( $path, '/' );
        }

        foreach ( explode( '/', $path ) as $segment ) {
            if ( '' === $segment || '.' === $segment ) {
                continue;
            }

            if ( '..' === $segment ) {
                if ( ! empty( $segments ) && '..' !== end( $segments ) ) {
                    array_pop( $segments );
                    continue;
                }

                if ( '' === $prefix ) {
                    $segments[] = $segment;
                }

                continue;
            }

            $segments[] = $segment;
        }

        return $prefix . implode( '/', $segments );
    }

    /**
     * Called when WordPress is fully loaded
     */
    public function on_wp_loaded() {
        // Check for manual flush parameter
        if ( isset( $_GET['wp_app_flush'] ) && current_user_can( 'manage_options' ) ) {
            $this->router->flush_rules();

            // Show success message
            add_action(
                'wp_head',
                function () {
					echo '<script>console.log("WpApp: Rewrite rules flushed successfully!");</script>';
				}
            );

            // Redirect to clean URL
            wp_redirect( remove_query_arg( 'wp_app_flush' ) );
            exit;
        }

        // Flush rewrite rules if needed
        if ( get_option( 'wp_app_flush_rewrite_rules', false ) ) {
            global $wp_rewrite;
            $url_path = $this->router->get_url_path();
            $expected = '^' . preg_quote( $url_path, '/' ) . '/?$';
            if ( ! isset( $wp_rewrite->extra_rules_top[ $expected ] ) ) {
                // Registry::add_all_rewrite_rules hasn't run yet — defer flush to next request.
                return;
            }
            $this->router->flush_rules();
            delete_option( 'wp_app_flush_rewrite_rules' );
        }
    }

    /**
     * Register this app with the My Apps plugin
     *
     * Uses the 'my_apps_plugins' filter provided by the My Apps plugin.
     *
     * @see https://wordpress.org/plugins/my-apps/
     * @param array $apps Existing apps array
     * @return array Modified apps array
     */
    public function register_my_apps( $apps ) {
        $app_path = $this->router->get_app_path();

        $name = $this->get_launcher_name();

        $apps[ $app_path ] = array_merge(
            isset( $apps[ $app_path ] ) && is_array( $apps[ $app_path ] ) ? $apps[ $app_path ] : [],
            [
                'name' => $name,
                'url'  => home_url( '/' . $app_path . '/' ),
            ],
            $this->get_my_apps_icon_data()
        );

        return $apps;
    }

    /**
     * Display name for launcher entries: the `launcher` string, else the app name.
     *
     * @return string
     */
    private function get_launcher_name() {
        return is_string( $this->launcher ) && '' !== $this->launcher ? $this->launcher : $this->get_app_name();
    }

    /** Render a virtual public page through the active WordPress theme. */
    public function render_login_landing( $login_url ) {
        global $wp_query, $post;

        $content  = '<div class="wp-app-landing-intro">' . $this->prepend_login_intro( '' ) . '</div>';
        $content .= '<p><a href="' . esc_url( $login_url ) . '">' . esc_html__( 'Log in', 'wp-app' ) . '</a></p>';
        wp_enqueue_style( 'wp-app-login', wp_app_get_asset_url( 'wp-app-login.css' ), [ 'dashicons' ], WP_APP_VERSION );

        // phpcs:ignore WordPress.WP.GlobalVariablesOverride.Prohibited -- Provide the virtual page to the active theme loop.
        $post = new \WP_Post(
            (object) [
				'ID'             => 0,
				'post_author'    => 0,
				'post_date'      => current_time( 'mysql' ),
				'post_date_gmt'  => current_time( 'mysql', true ),
				'post_title'     => '',
				'post_content'   => $content,
				'post_excerpt'   => '',
				'post_status'    => 'publish',
				'post_type'      => 'page',
				'post_name'      => $this->router->get_url_path(),
				'post_parent'    => 0,
				'comment_status' => 'closed',
				'ping_status'    => 'closed',
				'filter'         => 'raw',
			]
        );
        // This is a theme page, not an isolated app screen. Clear routing context
        // before theme hooks enqueue assets so WpApp keeps the theme's CSS and JS.
        unset( $wp_query->query_vars['wp_app_request'], $wp_query->query_vars['wp_app_path'] );
        $wp_query->posts             = [ $post ];
        $wp_query->post              = $post;
        $wp_query->post_count        = 1;
        $wp_query->found_posts       = 1;
        $wp_query->current_post      = -1;
        $wp_query->is_404            = false;
        $wp_query->is_home           = false;
        $wp_query->is_archive        = false;
        $wp_query->is_page           = true;
        $wp_query->is_singular       = true;
        $wp_query->queried_object    = $post;
        $wp_query->queried_object_id = 0;
        setup_postdata( $post );
        status_header( 200 );
        nocache_headers();

        $template = get_page_template();
        if ( ! $template ) {
            $template = get_index_template();
        }
        if ( $template ) {
            include $template;
        } else {
            get_header();
            echo '<main>' . wp_kses_post( $content ) . '</main>';
            get_footer();
        }
    }

    /** The app identifier selects presentation only. WordPress handles redirect_to. */
    public function register_login_intro() {
        // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- Read-only login presentation.
        $context = $_GET['wp_app'] ?? '';
        if ( isset( $_REQUEST['interim-login'] ) || ! is_string( $context ) || wp_unslash( $context ) !== $this->router->get_url_path() ) {
            return;
        }
        if ( ! Settings::get_settings()['show_login_intro'] || '404' === Settings::get_anonymous_access() ) {
            return;
        }

        add_action(
            'login_enqueue_scripts',
            static function () {
                wp_enqueue_style( 'wp-app-login', wp_app_get_asset_url( 'wp-app-login.css' ), [ 'login' ], WP_APP_VERSION );
            }
        );
        add_filter( 'login_message', [ $this, 'prepend_login_intro' ] );
    }

    /** Keep WordPress notices between the introduction and the login form. */
    public function prepend_login_intro( $message ) {
        $name        = $this->get_app_name();
        $icon        = $this->get_my_apps_icon_data();
        $description = Settings::get_plugin_description( $this->template_directory );
        $html        = '<div class="wp-app-login-intro"><strong>';
        if ( ! empty( $icon['icon_url'] ) ) {
            $html .= '<img width="24" height="24" alt="" src="' . esc_url( $icon['icon_url'] ) . '">';
        } elseif ( ! empty( $icon['dashicon'] ) ) {
            $html .= '<span class="dashicons ' . esc_attr( $icon['dashicon'] ) . '" aria-hidden="true"></span>';
        }
        /* translators: %s: App name. */
        $html .= sprintf( esc_html__( 'Curious about %s?', 'wp-app' ), esc_html( $name ) ) . '</strong>';
        if ( '' !== $description ) {
            $html .= '<span>' . esc_html( $description ) . '</span>';
        }
        $html .= '<span>' . esc_html__( 'You can have your own, too.', 'wp-app' ) . '</span>';
        $html .= '<a rel="noreferrer" href="' . esc_url( $this->app_url, [ 'https', 'http' ] ) . '">';
        /* translators: %s: App name. */
        $html .= sprintf( esc_html__( 'Explore %s →', 'wp-app' ), esc_html( $name ) ) . '</a></div>';
        return $html . $message;
    }

    /**
     * Get normalized icon data for My Apps-compatible consumers.
     *
     * @return array Icon data using one of the My Apps icon keys.
     */
    private function get_my_apps_icon_data() {
        $data = [];

        if ( is_string( $this->app_icon ) && '' !== trim( $this->app_icon ) ) {
            $icon = trim( $this->app_icon );

            if ( 0 === strpos( $icon, 'dashicons-' ) ) {
                $data['dashicon'] = $icon;
            } else {
                $data['icon_url'] = $icon;
            }
        }

        return array_merge( $data, $this->get_icon_style_data() );
    }

    /**
     * Get the icon tile styling (background, foreground, shadow) for launchers.
     *
     * Only styles that pass validation are returned, so a typo degrades to the
     * launcher's default look instead of producing broken markup.
     *
     * @return array Zero or more of icon_background, icon_color, icon_shadow.
     */
    private function get_icon_style_data() {
        $data = [];

        $background = self::sanitize_icon_css_value( $this->app_icon_background );
        if ( '' !== $background ) {
            $data['icon_background'] = $background;
        }

        $color = self::sanitize_icon_css_value( $this->app_icon_color );
        if ( '' !== $color ) {
            $data['icon_color'] = $color;
        }

        if ( true === $this->app_icon_shadow ) {
            $data['icon_shadow'] = true;
        } else {
            $shadow = self::sanitize_icon_css_value( $this->app_icon_shadow );
            if ( '' !== $shadow ) {
                $data['icon_shadow'] = $shadow;
            }
        }

        return $data;
    }

    /**
     * Restrict a CSS colour, gradient or shadow value to a safe character set.
     *
     * Allows hex colours, named colours, rgb()/hsl() functions, gradients and
     * shadow lists; rejects anything that could break out of a style attribute
     * or pull in external resources (url(), var(), expressions).
     *
     * @param mixed $value Raw config value.
     * @return string Sanitized value, or an empty string when rejected.
     */
    public static function sanitize_icon_css_value( $value ) {
        if ( ! is_string( $value ) ) {
            return '';
        }

        $value = trim( preg_replace( '/\s+/', ' ', $value ) );

        if ( '' === $value || strlen( $value ) > 300 ) {
            return '';
        }

        if ( preg_match( '/[^a-z0-9#.,%()\/\s+-]/i', $value ) ) {
            return '';
        }

        if ( substr_count( $value, '(' ) !== substr_count( $value, ')' ) ) {
            return '';
        }

        if ( preg_match( '/(?:^|[^a-z-])(?:url|var|attr|expression|image-set|element|env)\s*\(/i', $value ) ) {
            return '';
        }

        return $value;
    }

    /**
     * Get the router instance
     */
    public function router() {
        return $this->router;
    }

    /**
     * Get the router instance (alias for router())
     */
    public function get_router() {
        return $this->router;
    }

    /**
     * Get the masterbar instance
     */
    public function masterbar() {
        return $this->masterbar;
    }

    /**
     * Add a route (convenience method)
     */
    public function route( $pattern, $template = '', $vars = [], $capability = null ) {
        $this->router->add_route( $pattern, $template, $vars, $capability );

        // Schedule rewrite rules flush
        update_option( 'wp_app_flush_rewrite_rules', true );
    }

    /**
     * Set the minimum capability required to access this app
     *
     * @param string $capability WordPress capability (e.g., 'read', 'edit_posts', 'manage_options')
     */
    public function require_capability( $capability ) {
        $this->required_capability = $capability;
        $this->router->set_required_capability( $capability );

        // Register capability with global registry
        $url_path = $this->router->get_url_path();
        \WpApp\Registry::register_app_capability( $url_path, $capability );
    }

    /**
     * Get the required capability for this app
     *
     * @return string|null Required capability or null if none set
     */
    public function get_required_capability() {
        return $this->required_capability;
    }

    /**
     * Register a custom role for this app
     *
     * @param string $role_key Role key (e.g., 'app_user', 'app_moderator')
     * @param string $display_name Human-readable role name
     * @param array $capabilities Array of capabilities for this role
     */
    public function add_role( $role_key, $display_name, $capabilities = [] ) {
        // Prefix role key with app name to avoid conflicts
        $prefixed_role_key = $this->get_prefixed_role_key( $role_key );

        // Store role information
        $this->custom_roles[ $role_key ] = [
            'key'          => $prefixed_role_key,
            'display_name' => $display_name,
            'capabilities' => $capabilities,
            'original_key' => $role_key,
        ];

        // Register the role with WordPress
        add_role( $prefixed_role_key, $display_name, $capabilities );

        // Add to user profile if we're in admin
        add_action( 'init', [ $this, 'setup_user_profile_integration' ] );
    }

    /**
     * Get prefixed role key to avoid conflicts
     *
     * @param string $role_key Original role key
     * @return string Prefixed role key
     */
    private function get_prefixed_role_key( $role_key ) {
        $app_slug = str_replace( [ '/', '-', ' ' ], '_', $this->router->get_url_path() );
        return $app_slug . '_' . $role_key;
    }

    /**
     * Set up user profile integration for custom roles
     */
    public function setup_user_profile_integration() {
        if ( ! is_admin() || empty( $this->custom_roles ) ) {
            return;
        }

        // Hook into user profile display
        add_action( 'show_user_profile', [ $this, 'display_custom_roles_in_profile' ] );
        add_action( 'edit_user_profile', [ $this, 'display_custom_roles_in_profile' ] );

        // Hook into user profile saving
        add_action( 'personal_options_update', [ $this, 'save_custom_roles_from_profile' ] );
        add_action( 'edit_user_profile_update', [ $this, 'save_custom_roles_from_profile' ] );
    }

    /**
     * Display custom roles in user profile
     *
     * @param WP_User $user User object
     */
    public function display_custom_roles_in_profile( $user ) {
        if ( ! current_user_can( 'edit_users' ) || empty( $this->custom_roles ) ) {
            return;
        }

        $app_name = $this->get_app_name();
        ?>
        <h3><?php echo esc_html( $app_name . ' Roles' ); ?></h3>
        <table class="form-table">
            <tr>
                <th><label><?php echo esc_html( $app_name . ' Access' ); ?></label></th>
                <td>
                    <fieldset>
                        <legend class="screen-reader-text"><span><?php echo esc_html( $app_name . ' roles' ); ?></span></legend>
                        <?php foreach ( $this->custom_roles as $role_data ) : ?>
                            <label>
                                <input type="checkbox"
                                        name="wp_app_roles[]"
                                        value="<?php echo esc_attr( $role_data['key'] ); ?>"
                                        <?php checked( in_array( $role_data['key'], $user->roles ) ); ?> />
                                <?php echo esc_html( $role_data['display_name'] ); ?>
                                <?php if ( ! empty( $role_data['capabilities'] ) ) : ?>
                                    <span class="description">(<?php echo esc_html( implode( ', ', array_keys( $role_data['capabilities'] ) ) ); ?>)</span>
                                <?php endif; ?>
                            </label><br>
                        <?php endforeach; ?>
                        <p class="description">
                            <?php printf( 'Grant access to %s features by selecting appropriate roles.', esc_html( $app_name ) ); ?>
                        </p>
                    </fieldset>
                </td>
            </tr>
        </table>
        <?php
    }

    /**
     * Save custom roles from user profile
     *
     * @param int $user_id User ID being updated
     */
    public function save_custom_roles_from_profile( $user_id ) {
        if ( ! current_user_can( 'edit_users' ) || empty( $this->custom_roles ) ) {
            return;
        }

        $user           = new WP_User( $user_id );
        $selected_roles = isset( $_POST['wp_app_roles'] ) ? array_map( 'sanitize_text_field', $_POST['wp_app_roles'] ) : [];

        // Remove existing app roles
        foreach ( $this->custom_roles as $role_data ) {
            $user->remove_role( $role_data['key'] );
        }

        // Add selected roles
        foreach ( $selected_roles as $role_key ) {
            if ( $this->is_valid_app_role( $role_key ) ) {
                $user->add_role( $role_key );
            }
        }
    }

    /**
     * Check if a role key is a valid app role
     *
     * @param string $role_key Role key to validate
     * @return bool True if valid app role
     */
    private function is_valid_app_role( $role_key ) {
        foreach ( $this->custom_roles as $role_data ) {
            if ( $role_data['key'] === $role_key ) {
                return true;
            }
        }
        return false;
    }

    /**
     * Add masterbar menu item as submenu (convenience method)
     */
    public function add_menu_item( $id, $title, $href = '', $args = [] ) {
        $this->masterbar->add_menu_item( $id, $title, $href, $args );
    }

    /**
     * Register an app theme with optional template overrides.
     *
     * Theme names are commonly translated. Requiring registration on the
     * app-specific init filter prevents those translations from being loaded
     * before WordPress' init action.
     *
     * @return bool Whether the theme was registered.
     */
    public function register_theme( $slug, $name, $template_directory = '' ) {
        $init_filter = $this->get_init_filter_name();

        if ( ! function_exists( 'doing_filter' ) || ! doing_filter( $init_filter ) ) {
            if ( function_exists( '_doing_it_wrong' ) ) {
                _doing_it_wrong(
                    __METHOD__,
                    sprintf(
                        'Themes must be registered inside the %s filter so translated theme names are not loaded before init.',
                        $init_filter
                    ),
                    '2.0.0'
                );
            }

            return false;
        }

        return $this->themes->register( $slug, $name, $template_directory );
    }

    /** Get registered app themes. */
    public function get_themes() {
        return $this->themes->get_themes();
    }

    /** Get the current user's selected app theme. */
    public function get_selected_theme() {
        return $this->themes->get_selected();
    }

    /**
     * Add top-level masterbar menu item (convenience method)
     */
    public function add_top_level_menu_item( $id, $title, $href = '', $args = [] ) {
        $this->masterbar->add_top_level_menu_item( $id, $title, $href, $args );
    }

    /**
     * Add masterbar user menu item (convenience method)
     */
    public function add_user_menu_item( $id, $title, $href = '', $args = [] ) {
        $this->masterbar->add_user_menu_item( $id, $title, $href, $args );
    }

    /**
     * Get current route parameters (convenience method)
     */
    public function get_route_params() {
        return $this->router->get_route_params();
    }

    /**
     * Get a route parameter value (WordPress-style)
     *
     * @param string $var Parameter name
     * @param mixed $default Default value if parameter doesn't exist
     * @return mixed Parameter value
     */
    public function get_route_var( $var, $default = '' ) {
        return get_query_var( $var, $default );
    }

    /**
     * Check if we're on an app request
     */
    public function is_app_request() {
        return $this->router->is_app_request();
    }

    /**
     * Set template directory
     */
    public function set_template_directory( $directory ) {
        $this->template_directory = $directory;
        $this->router             = new Router( $directory );
    }

    /**
     * Enable/disable masterbar
     */
    public function enable_masterbar( $enable = true ) {
        if ( $enable ) {
            $this->masterbar->auto_render();
        } else {
            remove_action( 'wp_app_body_open', [ $this->masterbar, 'echo_render' ] );
        }
    }

    /**
     * Configure which WordPress admin bar items to remove on app pages
     *
     * @param array $items_to_remove Array of admin bar item IDs to remove
     */
    public function remove_admin_bar_items( $items_to_remove ) {
        $this->masterbar->set_removed_admin_bar_items( $items_to_remove );
    }

    /**
     * Remove all WordPress admin bar items and show only app items
     */
    public function clear_admin_bar() {
        $this->masterbar->remove_all_wp_admin_bar_items();
    }

    /**
     * Clear all app menu items
     */
    public function clear_menu_items() {
        $this->masterbar->clear_all_menu_items();
    }

    /**
     * Set whether to show masterbar for anonymous/logged-out users
     *
     * @param bool $show True to show, false to hide for logged-out users
     */
    public function show_masterbar_for_anonymous( $show = true ) {
        $this->masterbar->show_for_anonymous( $show );
    }

    /**
     * Set whether to add the main app link to the admin bar
     *
     * Disable this if you already have a CPT or other mechanism that adds
     * its own admin bar entry and you don't want wp-app to add a duplicate.
     *
     * @param bool $add True to add, false to skip
     */
    public function admin_bar_app_link( $add = true ) {
        $this->masterbar->admin_bar_app_link( $add );
    }

    /**
     * Enable Progressive Web App support for this app.
     *
     * @param array $config PWA manifest and offline cache configuration.
     * @return array Normalized PWA configuration.
     */
    public function enable_pwa( $config = [] ) {
        if ( ! isset( $config['name'] ) ) {
            $config['name'] = $this->get_app_name();
        }

        if ( ! isset( $config['short_name'] ) ) {
            $config['short_name'] = $config['name'];
        }

        $this->pwa_config = Pwa::register( $this->router->get_url_path(), $config );

        return $this->pwa_config;
    }

    /**
     * Get the normalized PWA configuration, when enabled.
     *
     * @return array|null PWA configuration or null.
     */
    public function get_pwa_config() {
        return $this->pwa_config;
    }

    /**
     * Get this app's PWA manifest URL with optional query args.
     *
     * @param array $args Query arguments.
     * @return string Manifest URL.
     */
    public function get_pwa_manifest_url( $args = [] ) {
        return Pwa::get_manifest_url( $this->router->get_url_path(), $args );
    }


    /**
     * Get app-specific configuration
     */
    public function get_config( $key = null, $default = null ) {
        $option_name = 'wp_app_config_' . str_replace( [ '/', '-' ], '_', $this->router->get_url_path() );
        $config      = get_option( $option_name, [] );

        if ( $key === null ) {
            return $config;
        }

        return isset( $config[ $key ] ) ? $config[ $key ] : $default;
    }

    /**
     * Set app-specific configuration
     */
    public function set_config( $key, $value = null ) {
        $option_name = 'wp_app_config_' . str_replace( [ '/', '-' ], '_', $this->router->get_url_path() );
        $config      = get_option( $option_name, [] );

        if ( is_array( $key ) ) {
            $config = array_merge( $config, $key );
        } else {
            $config[ $key ] = $value;
        }

        update_option( $option_name, $config );
    }
}
