(function () {
    let pending = false;
    function fitPins() {
        const bar = document.getElementById('wpadminbar');
        if (!bar) return;
        const pins = Array.from(bar.querySelectorAll('#wp-admin-bar-root-default > .wp-app-desktop-pin'));
        pins.forEach(pin => pin.removeAttribute('data-wp-app-pin-overflow'));
        if (window.innerWidth <= 782) {
            updateLauncher(bar, pins);
            return;
        }
        const menus = Array.from(bar.querySelectorAll('.quicklinks > ul'));
        let used = menus.reduce((total, menu) => total + Array.from(menu.children).reduce((width, item) => width + item.getBoundingClientRect().width, 0), 0);
        const available = bar.getBoundingClientRect().width;
        // Remove the last pins first, leaving room for the launcher's button.
        pins.reverse().forEach(function (pin) {
            if (used <= available) return;
            used -= pin.getBoundingClientRect().width;
            pin.setAttribute('data-wp-app-pin-overflow', '');
        });
        updateLauncher(bar, pins);
    }
    function updateLauncher(bar, pins) {
        const launcher = bar.querySelector('#wp-admin-bar-wp-app-admin-overflow');
        if (!launcher) return;
        const links = Array.from(launcher.querySelectorAll('li.wp-app-admin-overflow-link > a'));
        // Registered launcher URLs include a trailing slash; toolbar URLs may not.
        function appUrl(link) {
            const url = new URL(link.href);
            url.pathname = url.pathname.replace(/\/+$/, '') || '/';
            return url.href;
        }
        const activeApps = Array.from(bar.querySelectorAll('#wp-admin-bar-root-default > .wp-app-main-menu-item'));
        const visiblePins = new Set(pins.concat(activeApps).filter(pin => pin.getClientRects().length && !pin.hasAttribute('data-wp-app-pin-overflow')).map(pin => pin.querySelector(':scope > a')).filter(Boolean).map(appUrl));
        const settingsOnly = window.innerWidth > 782 && links.length > 0 &&
            !!launcher.querySelector('#wp-admin-bar-wp-app-admin-overflow-settings') &&
            links.every(link => visiblePins.has(appUrl(link)));
        launcher.toggleAttribute('data-wp-app-settings-only', settingsOnly);
    }
    function positionMenu() {
        pending = false;
        fitPins();
        const item = document.getElementById('wp-admin-bar-wp-app-admin-overflow');
        const menu = item && item.querySelector(':scope > .ab-sub-wrapper');
        if (!menu) return;
        menu.style.removeProperty('--wp-app-overflow-offset');
        if (window.innerWidth <= 782 || !menu.getClientRects().length) return;
        const button = item.querySelector(':scope > .ab-item');
        if (!button) return;
        const bounds = menu.getBoundingClientRect();
        const viewportWidth = document.documentElement.clientWidth;
        const left = Math.max(8, Math.min(button.getBoundingClientRect().left, viewportWidth - bounds.width - 8));
        menu.style.setProperty('--wp-app-overflow-offset', (left - bounds.left) + 'px');
    }
    function schedule() {
        if (!pending) {
            pending = true;
            requestAnimationFrame(positionMenu);
        }
    }
    function toolbarEvent(event) {
        if (event.target instanceof Element && event.target.closest('#wpadminbar')) schedule();
    }
    document.addEventListener('mouseover', toolbarEvent);
    document.addEventListener('focusin', toolbarEvent);
    document.addEventListener('click', toolbarEvent);
    document.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    // Toolbar nodes are replaced after settings edits; observe the current DOM
    // instead of attaching listeners to nodes which may be removed.
    new MutationObserver(function (changes) {
        if (changes.some(change => change.target instanceof Element && change.target.closest('#wpadminbar'))) schedule();
    }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    document.addEventListener('DOMContentLoaded', schedule);
    if (document.fonts) document.fonts.ready.then(schedule);
    schedule();
})();
