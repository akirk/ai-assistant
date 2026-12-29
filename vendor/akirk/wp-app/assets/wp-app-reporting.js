(() => {
    function fallback(image) {
        if (!image.matches('.wp-app-profile-avatar img[data-fallback-src]') || image.dataset.fallbackUsed) return;
        image.dataset.fallbackUsed = '1';
        image.src = image.dataset.fallbackSrc;
    }
    document.addEventListener('error', event => {
        if (event.target instanceof HTMLImageElement) fallback(event.target);
    }, true);
    function initialize() {
        document.querySelectorAll('.wp-app-profile-avatar img[data-fallback-src]').forEach(image => {
            if (image.complete && !image.naturalWidth) fallback(image);
        });
        document.querySelectorAll('[data-reporting-profile]').forEach(root => {
            const enabled = root.querySelector('[data-profile-enabled]');
            const fields = root.querySelector('[data-profile-fields]');
            const link = root.querySelector('[data-profile-link-choice]');
            function update() {
                fields.disabled = !enabled.checked;
                const linked = enabled.checked && link.checked;
                root.querySelector('[data-profile-name]').hidden = linked;
                root.querySelector('[data-profile-link]').hidden = !linked;
                root.querySelector('[data-profile-site]').hidden = !linked;
                root.querySelector('[data-profile-no-site]').hidden = linked;
            }
            enabled.addEventListener('change', update);
            link.addEventListener('change', update);
            update();
        });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize);
    else initialize();
})();
