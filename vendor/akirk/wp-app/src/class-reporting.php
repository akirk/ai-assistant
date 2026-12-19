<?php

namespace WpApp;

if ( class_exists( 'WpApp\Reporting' ) ) {
    return;
}

/** Opt-in installation reports and separately consented public contributions. */
class Reporting {
    const OPTION   = 'wp_app_reporting';
    const HOOK     = 'wp_app_report_usage';
    const ENDPOINT = 'https://wpapps.kirk.at/wp-json/wpapps/v1/reports/';

    public static function init() {
        add_action( 'init', [ __CLASS__, 'schedule' ] );
        add_action( self::HOOK, [ __CLASS__, 'send' ] );
        add_action( 'admin_post_wp_app_reporting', [ __CLASS__, 'save' ] );
    }

    /** A site policy can suppress every reporting offer and all reporting network activity. */
    public static function allowed() {
        return (bool) apply_filters( 'wp_app_reporting_allowed', true );
    }

    /** IDs describe the app, never its local URL or customized title. */
    public static function apps() {
        $ids = [];
        foreach ( Registry::get_app_metadata() as $app ) {
            $id = $app['reporting_id'] ?? '';
            if ( is_string( $id ) && preg_match( '/^[a-z0-9][a-z0-9-]{0,79}$/D', $id ) ) {
                $ids[] = $id;
            }
        }
        $ids = array_values( array_unique( $ids ) );
        sort( $ids );
        return array_slice( $ids, 0, 100 );
    }

    /** Apps offer public links; callbacks are invoked only for previews or consented reports. */
    public static function providers() {
        if ( ! self::allowed() ) {
            return [];
        }
        $providers = apply_filters( 'wp_app_reporting_contributions', [] );
        $valid     = [];
        foreach ( is_array( $providers ) ? $providers : [] as $id => $provider ) {
            if ( is_string( $id ) && preg_match( '/^[a-z0-9][a-z0-9_-]{0,79}$/D', $id ) && is_array( $provider )
                && in_array( $provider['app'] ?? '', self::apps(), true )
                && is_string( $provider['label'] ?? null ) && is_string( $provider['description'] ?? null )
                && is_string( $provider['version'] ?? null ) && is_callable( $provider['callback'] ?? null ) ) {
                $valid[ $id ] = $provider;
            }
        }
        return $valid;
    }

    /** Keep the extension protocol deliberately narrow: public titles and HTTP(S) links only. */
    public static function links( $provider, $preview = false ) {
        $links = call_user_func( $provider['callback'] );
        $valid = [];
        foreach ( is_array( $links ) ? array_slice( $links, 0, 50 ) : [] as $link ) {
            if ( ! is_array( $link ) || ! is_string( $link['url'] ?? null ) || ! is_string( $link['title'] ?? null ) ) {
                continue;
            }
            $url = esc_url_raw( $link['url'], [ 'https', 'http' ] );
            if ( ! $url || ! wp_parse_url( $url, PHP_URL_HOST ) || strlen( $url ) > 2048 ) {
                continue;
            }
            $title = mb_substr( sanitize_text_field( $link['title'] ), 0, 200 );
            if ( '' !== $title && ! wp_parse_url( $url, PHP_URL_USER ) && ! wp_parse_url( $url, PHP_URL_PASS ) ) {
                $valid[] = [
					'title' => $title,
					'url'   => $url,
				];
                if ( $preview && isset( $link['item_count'] ) && is_int( $link['item_count'] ) && $link['item_count'] >= 0 ) {
                    $valid[ count( $valid ) - 1 ]['item_count'] = $link['item_count'];
                }
            }
        }
        return $valid;
    }

    public static function payload( $state ) {
        if ( ! self::allowed() ) {
            return [];
        }
        $payload = [
			'version'       => 1,
			'apps'          => self::apps(),
			'contributions' => [],
		];
        foreach ( self::providers() as $id => $provider ) {
            // Changing the contribution contract requires fresh administrator consent.
            if ( ( $state['contributions'][ $id ] ?? null ) === $provider['version'] ) {
                $payload['contributions'][ $id ] = [
                    'app'   => $provider['app'],
                    'links' => self::links( $provider ),
                ];
            }
        }
        $profiles = ReportingProfile::profiles( $state );
        if ( $profiles ) {
            $payload['profiles'] = $profiles;
        }
        return $payload;
    }

    public static function schedule() {
        if ( ! self::allowed() ) {
            if ( wp_next_scheduled( self::HOOK ) ) {
                wp_clear_scheduled_hook( self::HOOK );
            }
            return;
        }
        $state = get_option( self::OPTION, [] );
        if ( ( ! empty( $state['enabled'] ) || ! empty( $state['delete_pending'] ) ) && ! wp_next_scheduled( self::HOOK ) ) {
            wp_schedule_event( time() + MINUTE_IN_SECONDS, 'hourly', self::HOOK );
        }
    }

    public static function send() {
        if ( ! self::allowed() ) {
            return;
        }
        $state = get_option( self::OPTION, [] );
        if ( ( empty( $state['enabled'] ) && empty( $state['delete_pending'] ) ) || time() < ( $state['next_attempt'] ?? 0 ) ) {
            return;
        }
        $lock = self::lock();
        if ( false === $lock ) {
            return;
        }
        try {
            self::transmit( get_option( self::OPTION, [] ) );
        } finally {
            self::unlock( $lock );
        }
    }

    /** Serialize cron and consent changes; expired workers cannot release another worker's lock. */
    private static function lock() {
        $lock = ( time() + 300 ) . ':' . bin2hex( random_bytes( 16 ) );
        if ( add_option( 'wp_app_reporting_lock', $lock, '', false ) ) {
            return $lock;
        }
        $previous = (string) get_option( 'wp_app_reporting_lock', '' );
        if ( $previous && (int) $previous < time() ) {
            self::unlock( $previous );
            if ( add_option( 'wp_app_reporting_lock', $lock, '', false ) ) {
                return $lock;
            }
        }
        return false;
    }

    private static function unlock( $lock ) {
        global $wpdb;
        // Compare-and-delete: a stale request must never delete a replacement lock.
        $wpdb->delete(
            $wpdb->options,
            [
				'option_name'  => 'wp_app_reporting_lock',
				'option_value' => $lock,
			]
        );
        wp_cache_delete( 'wp_app_reporting_lock', 'options' );
        wp_cache_delete( 'notoptions', 'options' );
    }

    private static function transmit( $state ) {
        $deleting = ! empty( $state['delete_pending'] );
        if ( empty( $state['id'] ) || empty( $state['token'] ) || ( empty( $state['enabled'] ) && ! $deleting ) ) {
            return;
        }
        try {
            $body = $deleting ? '' : wp_json_encode( self::payload( $state ) );
            if ( ! is_string( $body ) || strlen( $body ) > 262144 ) {
                throw new \RuntimeException( 'Report exceeds the payload limit.' );
            }
            $response = wp_remote_request(
                self::ENDPOINT . $state['id'],
                [
                    'method'              => $deleting ? 'DELETE' : 'PUT',
                    'timeout'             => 15,
                    'redirection'         => 0,
                    'limit_response_size' => 4096,
                    'user-agent'          => 'WPApps-Reporting/1',
                    'headers'             => [
						'Authorization' => 'Bearer ' . $state['token'],
						'Content-Type'  => 'application/json',
					],
                    'body'                => $body,
                ]
            );
            $success  = ! is_wp_error( $response ) && self::acknowledged( $deleting ? 'DELETE' : 'PUT', wp_remote_retrieve_response_code( $response ), wp_remote_retrieve_body( $response ) );
        } catch ( \Throwable $error ) {
            $success = false;
        }
        $state['last_success'] = $success ? time() : ( $state['last_success'] ?? 0 );
        $state['failed']       = ! $success;
        $state['next_attempt'] = time() + ( $success ? WEEK_IN_SECONDS : HOUR_IN_SECONDS );
        if ( $success && $deleting ) {
            $state = [
				'enabled'      => false,
				'last_success' => time(),
			];
            wp_clear_scheduled_hook( self::HOOK );
        }
        update_option( self::OPTION, $state, false );
    }

    /** A missing route or a successful HTML page is not confirmation that data was saved or removed. */
    public static function acknowledged( $method, $status, $body = '' ) {
        if ( 'DELETE' === $method ) {
            return 204 === $status;
        }
        $data = json_decode( $body, true );
        return 'PUT' === $method && 200 === $status && is_array( $data ) && true === ( $data['saved'] ?? null );
    }

    /** Separate from navigation settings, whose form is saved asynchronously. */
    public static function save() {
        if ( ! self::allowed() ) {
            wp_die( esc_html__( 'Reporting has been disabled by this site.' ), '', [ 'response' => 403 ] );
        }
        if ( ! current_user_can( 'manage_options' ) ) {
            wp_die( esc_html__( 'You cannot change reporting settings.' ), '', [ 'response' => 403 ] );
        }
        check_admin_referer( 'wp_app_reporting' );
        if ( 'POST' !== ( $_SERVER['REQUEST_METHOD'] ?? '' ) ) {
            wp_die( esc_html__( 'A POST request is required.' ), '', [ 'response' => 405 ] );
        }
        $lock = self::lock();
        if ( false === $lock ) {
            wp_die( esc_html__( 'A report is being sent. Please try again shortly.' ), '', [ 'response' => 409 ] );
        }
        try {
            $state  = get_option( self::OPTION, [] );
            $enable = ! empty( $_POST['enabled'] );
            if ( $enable ) {
                $state['id']             = $state['id'] ?? wp_generate_uuid4();
                $state['token']          = $state['token'] ?? bin2hex( random_bytes( 32 ) );
                $state['enabled']        = true;
                $state['delete_pending'] = false;
                $state['contributions']  = [];
                $selected                = isset( $_POST['contributions'] ) && is_array( $_POST['contributions'] ) ? wp_unslash( $_POST['contributions'] ) : [];
                foreach ( self::providers() as $id => $provider ) {
                    if ( isset( $selected[ $id ] ) && $selected[ $id ] === $provider['version'] ) {
                        $state['contributions'][ $id ] = $provider['version'];
                    }
                }
            } else {
                $state['enabled']        = false;
                $state['profiles']       = [];
                $state['contributions']  = [];
                $state['delete_pending'] = ! empty( $state['id'] );
            }
            if ( $enable ) {
                $state = ReportingProfile::update_state( $state, get_current_user_id(), ! empty( $_POST['profile_enabled'] ), ! empty( $_POST['profile_link'] ), sanitize_text_field( wp_unslash( $_POST['profile_snapshot'] ?? '' ) ) );
            }
            if ( ! is_wp_error( $state ) ) {
                $state['next_attempt'] = 0;
                update_option( self::OPTION, $state, false );
            }
        } finally {
            self::unlock( $lock );
        }
        // wp_die() exits without running finally, so respond only after releasing the lock.
        if ( is_wp_error( $state ) ) {
            wp_die( esc_html( $state->get_error_message() ), '', [ 'response' => 400 ] );
        }
        self::schedule();
        self::send();
        wp_safe_redirect( admin_url( 'options-general.php?page=wp-apps' ) );
        exit;
    }

    public static function render_settings() {
        if ( ! self::allowed() ) {
            return;
        }
        $state = get_option( self::OPTION, [] );
        $apps  = self::apps();
        ?>
        <details class="wp-app-settings-section wp-app-reporting-section">
            <summary><h2><?php echo esc_html__( 'Help show that people use WP Apps' ); ?></h2></summary>
            <p>
                <?php
                printf(
                    /* translators: %s: link to the WP Apps website. */
                    esc_html__( 'Help others discover WP Apps on %s. Share app usage privately, with an optional public profile and links.' ),
                    '<a href="' . esc_url( 'https://wpapps.kirk.at/' ) . '">wpapps.kirk.at</a>'
                );
                ?>
            </p>
            <?php if ( ! empty( $state['delete_pending'] ) ) : ?>
                <p role="status"><?php echo esc_html__( 'Reporting is off. Removal is pending; it will be retried automatically.' ); ?></p>
            <?php elseif ( ! empty( $state['failed'] ) ) : ?>
                <p role="status"><?php echo esc_html__( 'The last request failed. Your saved choices will be retried automatically.' ); ?></p>
            <?php elseif ( ! empty( $state['last_success'] ) && ! empty( $state['enabled'] ) ) : ?>
                <p><?php echo esc_html( sprintf( /* translators: %s: date and time. */ __( 'Last successful report: %s' ), wp_date( 'Y-m-d H:i', $state['last_success'] ) ) ); ?></p>
            <?php elseif ( ! empty( $state['last_success'] ) ) : ?>
                <p><?php echo esc_html( sprintf( /* translators: %s: date and time. */ __( 'Report removed: %s' ), wp_date( 'Y-m-d H:i', $state['last_success'] ) ) ); ?></p>
            <?php endif; ?>
            <form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" data-wp-app-reporting-form>
                <input type="hidden" name="action" value="wp_app_reporting">
                <input type="hidden" name="_wpnonce" value="<?php echo esc_attr( wp_create_nonce( 'wp_app_reporting' ) ); ?>">
                <p><label><input type="checkbox" name="enabled" value="1" <?php checked( ! empty( $state['enabled'] ) ); ?>> <?php echo esc_html__( 'Include this installation in community counts' ); ?></label></p>
                <details class="wp-app-reporting-info">
                    <summary><?php echo esc_html( sprintf( /* translators: %d: number of apps. */ __( 'Apps and privacy (%d)' ), count( $apps ) ) ); ?></summary>
                    <ul class="wp-app-reporting-apps">
                        <?php foreach ( $apps as $app_id ) : ?>
                            <li><?php echo esc_html( $app_id ); ?></li>
                        <?php endforeach; ?>
                    </ul>
                    <p class="description"><?php echo esc_html__( 'A random installation ID is also sent to update this report without counting it twice.' ); ?></p>
                    <p><?php echo esc_html__( 'Reports are sent weekly and expire after 90 days without updates. Private reports contain app identifiers and a random installation ID, without your site address or account details. The receiving server can see your connection’s IP address.' ); ?></p>
                    <p><?php echo esc_html__( 'Saving updates your report immediately. Turning sharing off requests removal; failed requests retry hourly while WP Apps runs. Later changes can take up to a week to reach the catalog.' ); ?></p>
                </details>
                <?php ReportingProfile::render_settings( $state ); ?>
                <?php $providers = self::providers(); ?>
                <?php foreach ( $providers as $id => $provider ) : ?>
                    <p><label><input type="checkbox" name="contributions[<?php echo esc_attr( $id ); ?>]" value="<?php echo esc_attr( $provider['version'] ); ?>" <?php checked( ( $state['contributions'][ $id ] ?? null ) === $provider['version'] ); ?>> <?php echo esc_html( $provider['label'] ); ?></label></p>
                    <details class="wp-app-reporting-info"><summary><?php echo esc_html__( 'Preview public links offered by this app' ); ?></summary>
                        <p><?php echo esc_html( $provider['description'] ); ?></p>
                        <?php
                        try {
                            $links = self::links( $provider, true );
                        } catch ( \Throwable $error ) {
                            $links = [];
                            echo '<p>' . esc_html__( 'This app could not prepare its contribution. Please try again later.' ) . '</p>';
                        }
                        ?>
                        <?php if ( ! $links ) : ?>
                            <p><?php echo esc_html__( 'No public links are currently available.' ); ?></p>
                        <?php else : ?>
                            <ul class="wp-app-reporting-preview">
                                <?php foreach ( $links as $link ) : ?>
                                    <li>
                                        <a href="<?php echo esc_url( $link['url'] ); ?>" target="_blank" rel="noopener noreferrer"><?php echo esc_html( $link['title'] ); ?></a>
                                        <?php if ( isset( $link['item_count'] ) ) : ?>
                                            <br><span>
                                            <?php
                                            /* translators: %s: number of shared items. */
                                            printf( esc_html( _n( '%s shared item', '%s shared items', $link['item_count'] ) ), esc_html( number_format_i18n( $link['item_count'] ) ) );
                                            ?>
                                            </span>
                                        <?php endif; ?>
                                    </li>
                                <?php endforeach; ?>
                            </ul>
                        <?php endif; ?>
                    </details>
                <?php endforeach; ?>
                <p class="description"><?php echo esc_html__( 'Public profiles and links require app reporting and are reviewed. Listing is not guaranteed.' ); ?></p>
                <?php submit_button( __( 'Save sharing choices' ), 'secondary', 'submit', true ); ?>
            </form>
        </details>
        <?php
    }
}
