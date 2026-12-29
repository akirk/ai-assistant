(function($) {
    'use strict';

    var __ = window.wp.i18n.__;
    var _n = window.wp.i18n._n;
    var sprintf = window.wp.i18n.sprintf;

    $.extend(window.aiAssistant, {
        closeSlashCommandMenu: function() {
            $('#ai-assistant-command-menu').remove();
            $('#ai-assistant-input').removeAttr('aria-controls');
            this.slashCommandSelection = -1;
        },

        updateSlashCommandMenu: function(showAllThemes) {
            this.closeSlashCommandMenu();
            var $input = $('#ai-assistant-input');
            var options = this.getSlashCommandOptions($input.val(), showAllThemes);
            if (!options.length) return;
            var $menu = $('<div id="ai-assistant-command-menu" class="ai-command-menu" role="group" aria-label="Chat commands"></div>');
            options.forEach(function(option) {
                var $button = $('<button type="button" class="ai-command-option"></button>');
                $button.attr('data-command', option.command);
                $button.append($('<strong></strong>').text(option.command));
                $button.append($('<span></span>').text(option.label));
                $menu.append($button);
            });
            $input.closest('.ai-assistant-input-area').append($menu);
            $input.attr('aria-controls', 'ai-assistant-command-menu');
        },

        selectSlashCommand: function(command) {
            var $input = $('#ai-assistant-input');
            this.closeSlashCommandMenu();
            $input.val(command === '/theme' ? '/theme ' : command).trigger('input').trigger('focus');
            if (command !== '/theme') this.closeSlashCommandMenu();
        },

        handleSlashCommandKey: function(event) {
            var $options = $('#ai-assistant-command-menu .ai-command-option');
            if (!$options.length) return false;
            if (event.key === 'Escape') {
                this.closeSlashCommandMenu();
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                var direction = event.key === 'ArrowDown' ? 1 : -1;
                this.slashCommandSelection = (this.slashCommandSelection + direction + $options.length) % $options.length;
                $options.removeClass('is-selected');
                var $selected = $options.eq(this.slashCommandSelection).addClass('is-selected');
                $selected[0].scrollIntoView({ block: 'nearest' });
            } else if (event.key === 'Enter' && !event.shiftKey && this.slashCommandSelection >= 0) {
                this.selectSlashCommand($options.eq(this.slashCommandSelection).attr('data-command'));
            } else {
                return false;
            }
            event.preventDefault();
            event.stopPropagation();
            return true;
        },

        addMessage: function(role, content, extraClass, options) {
            var $messages = $('#ai-assistant-messages');
            if (extraClass && typeof extraClass === 'object') {
                options = extraClass;
                extraClass = '';
            }
            options = options || {};

            var messageClass = 'ai-message ai-message-' + role;
            if (extraClass) {
                messageClass += ' ' + extraClass;
            }
            var hasTimestampOption = Object.prototype.hasOwnProperty.call(options, 'timestamp') ||
                Object.prototype.hasOwnProperty.call(options, '_ts');
            var hasMessageActions = (role === 'assistant' && !extraClass) || role === 'user';
            var timestamp = this.normalizeMessageTimestamp(options.timestamp || options._ts);
            if (!timestamp && !hasTimestampOption && hasMessageActions && this.getMessageTimestamp) {
                timestamp = this.getMessageTimestamp();
            }
            var displayContent = content;
            var copyContent = content;
            var fileContext = this.extractFileContextForDisplay
                ? this.extractFileContextForDisplay(content)
                : null;

            if (fileContext) {
                displayContent = fileContext.visibleText || __('Attached files', 'ai-assistant');
                copyContent = displayContent;
            }

            var formattedContent = this.formatContent(displayContent);
            if (fileContext && this.renderFileContextSummary) {
                formattedContent += this.renderFileContextSummary(fileContext.files);
            }

            var $message = $('<div class="' + messageClass + '">' +
                '<div class="ai-message-content">' + formattedContent + '</div>' +
                '</div>');
            if (timestamp) {
                $message.attr('data-message-timestamp', timestamp);
            }

            if (role === 'assistant' && !extraClass) {
                $message.attr('data-raw-content', content);
                $message.append(this.getMessageActions(timestamp));
                this.updateSummarizeVisibility();
            } else if (role === 'user') {
                $message.attr('data-raw-content', content);
                if (copyContent !== content) {
                    $message.attr('data-copy-content', copyContent);
                }
                $message.append(this.getUserMessageActions(timestamp));
            } else if (role === 'error' && options.retryable) {
                $message.addClass('ai-message-retryable');
                $message.append(this.getRetryErrorActions());
            }

            $messages.append($message);
            this.moveAiChangesSuggestionToEnd();
            this.scrollToBottom();
        },

        normalizeMessageTimestamp: function(timestamp) {
            timestamp = parseInt(timestamp, 10);
            return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : 0;
        },

        getDateTimeFormatSettings: function() {
            var config = typeof aiAssistantConfig !== 'undefined' ? aiAssistantConfig : {};
            var dateTime = config.dateTime || {};
            var dateFormat = dateTime.dateFormat || 'F j, Y';
            var timeFormat = dateTime.timeFormat || 'g:i a';

            return {
                dateFormat: dateFormat,
                timeFormat: timeFormat,
                dateTimeFormat: dateTime.dateTimeFormat || (dateFormat + ' ' + timeFormat).trim()
            };
        },

        formatWordPressDate: function(format, date) {
            if (window.wp && window.wp.date && typeof window.wp.date.dateI18n === 'function') {
                try {
                    return window.wp.date.dateI18n(format, date);
                } catch (e) {}
            }

            return this.formatPhpDateFallback(format, date);
        },

        formatPhpDateFallback: function(format, date) {
            var months = [
                'January', 'February', 'March', 'April', 'May', 'June',
                'July', 'August', 'September', 'October', 'November', 'December'
            ];
            var monthsShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            var weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
            var weekdaysShort = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
            var pad = function(value, length) {
                value = String(value);
                while (value.length < length) {
                    value = '0' + value;
                }
                return value;
            };
            var day = date.getDate();
            var month = date.getMonth();
            var year = date.getFullYear();
            var hours = date.getHours();
            var offset = -date.getTimezoneOffset();
            var offsetSign = offset >= 0 ? '+' : '-';
            var offsetAbs = Math.abs(offset);
            var offsetHours = pad(Math.floor(offsetAbs / 60), 2);
            var offsetMinutes = pad(offsetAbs % 60, 2);
            var tokens = {
                d: pad(day, 2),
                D: weekdaysShort[date.getDay()],
                j: day,
                l: weekdays[date.getDay()],
                m: pad(month + 1, 2),
                M: monthsShort[month],
                n: month + 1,
                F: months[month],
                Y: year,
                y: String(year).slice(-2),
                a: hours < 12 ? 'am' : 'pm',
                A: hours < 12 ? 'AM' : 'PM',
                g: (hours % 12) || 12,
                G: hours,
                h: pad((hours % 12) || 12, 2),
                H: pad(hours, 2),
                i: pad(date.getMinutes(), 2),
                s: pad(date.getSeconds(), 2),
                O: offsetSign + offsetHours + offsetMinutes,
                P: offsetSign + offsetHours + ':' + offsetMinutes,
                U: Math.floor(date.getTime() / 1000)
            };
            var output = '';

            format = String(format || '');
            for (var i = 0; i < format.length; i++) {
                var char = format.charAt(i);
                if (char === '\\' && i + 1 < format.length) {
                    output += format.charAt(i + 1);
                    i++;
                } else if (Object.prototype.hasOwnProperty.call(tokens, char)) {
                    output += tokens[char];
                } else {
                    output += char;
                }
            }

            return output;
        },

        getMessageDateKey: function(date) {
            return this.formatWordPressDate('Y-m-d', date);
        },

        formatMessageTimestamp: function(timestamp) {
            timestamp = this.normalizeMessageTimestamp(timestamp);
            if (!timestamp) {
                return '';
            }

            var date = new Date(timestamp);
            if (Number.isNaN(date.getTime())) {
                return '';
            }

            var settings = this.getDateTimeFormatSettings();
            var time = this.formatWordPressDate(settings.timeFormat, date);
            var now = new Date();
            if (this.getMessageDateKey(date) === this.getMessageDateKey(now)) {
                return time;
            }

            return this.formatWordPressDate(settings.dateTimeFormat, date);
        },

        formatMessageTimestampTitle: function(timestamp) {
            timestamp = this.normalizeMessageTimestamp(timestamp);
            if (!timestamp) {
                return '';
            }

            var date = new Date(timestamp);
            if (Number.isNaN(date.getTime())) {
                return '';
            }

            return this.formatWordPressDate(this.getDateTimeFormatSettings().dateTimeFormat, date);
        },

        getMessageTimestampHtml: function(timestamp) {
            var label = this.formatMessageTimestamp(timestamp);
            if (!label) {
                return '';
            }

            return '<span class="ai-message-timestamp" title="' +
                this.escapeAttribute(this.formatMessageTimestampTitle(timestamp)) +
                '">' + this.escapeHtml(label) + '</span>';
        },

        updateConversationReadOnlyUI: function() {
            var readOnly = !!this.conversationReadOnly;
            var $containers = $('.ai-assistant-chat-container, .ai-chat-main-header');
            if (readOnly) $containers.addClass('ai-conversation-readonly');
            else $containers.removeClass('ai-conversation-readonly');
            $('.ai-conversation-readonly-notice')
                .text(readOnly ? sprintf(__('Conversation by %s · Read-only', 'ai-assistant'), this.conversationAuthorName || __('another user', 'ai-assistant')) : '')
                .prop('hidden', !readOnly);
            $('#ai-assistant-attach, #ai-assistant-file-input').prop('disabled', readOnly);
            if (readOnly && this.hideAreaChangeSuggestion) this.hideAreaChangeSuggestion();
            $('#ai-assistant-back-to-mine').prop('hidden', !readOnly);
            $('.ai-assistant-input-area, #ai-assistant-new-chat').prop('hidden', readOnly).each(function() {
                // Floating themes use display: grid !important; hide the composer regardless of theme.
                if (readOnly) this.style.setProperty('display', 'none', 'important');
                else this.style.removeProperty('display');
            });
        },

        getMessageActions: function(timestamp) {
            return '<div class="ai-message-actions">' +
                '<button type="button" class="ai-action-btn ai-action-copy" title="' + this.escapeAttribute(__('Copy', 'ai-assistant')) + '">' +
                '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 9h9a2 2 0 012 2v9a2 2 0 01-2 2h-9a2 2 0 01-2-2v-9a2 2 0 012-2z"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>' +
                '</button>' +
                '<button type="button" class="ai-action-btn ai-action-summarize" title="' + this.escapeAttribute(__('Summarize conversation', 'ai-assistant')) + '">' +
                '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6"/><path d="M16 13H8"/><path d="M16 17H8"/><path d="M10 9H8"/></svg>' +
                '</button>' +
                this.getMessageTimestampHtml(timestamp) +
                '</div>';
        },

        getUserMessageActions: function(timestamp) {
            if (this.conversationReadOnly) return this.getMessageActions(timestamp);
            return '<div class="ai-message-actions">' +
                this.getMessageTimestampHtml(timestamp) +
                '<button type="button" class="ai-action-btn ai-action-copy" title="' + this.escapeAttribute(__('Copy', 'ai-assistant')) + '">' +
                '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 9h9a2 2 0 012 2v9a2 2 0 01-2 2h-9a2 2 0 01-2-2v-9a2 2 0 012-2z"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>' +
                '</button>' +
                '<button type="button" class="ai-action-btn ai-action-edit" title="' + this.escapeAttribute(__('Edit and resend', 'ai-assistant')) + '">' +
                '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>' +
                '</button>' +
                '<button type="button" class="ai-action-btn ai-action-retry" title="' + this.escapeAttribute(__('Retry', 'ai-assistant')) + '">' +
                '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 4v6h6"/><path d="M23 20v-6h-6"/><path d="M20.49 9A9 9 0 005.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 013.51 15"/></svg>' +
                '</button>' +
                '</div>';
        },

        getRetryErrorActions: function() {
            if (this.conversationReadOnly) return '';
            return '<div class="ai-message-actions ai-message-error-actions">' +
                '<button type="button" class="ai-action-btn ai-action-retry-last" title="' + this.escapeAttribute(__('Retry failed request', 'ai-assistant')) + '">' +
                '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 4v6h6"/><path d="M23 20v-6h-6"/><path d="M20.49 9A9 9 0 005.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 013.51 15"/></svg>' +
                '</button>' +
                '</div>';
        },

        updateSummarizeVisibility: function() {
            var $messages = $('#ai-assistant-messages');
            $messages.find('.ai-action-summarize').hide();
            var $lastAssistant = $messages.find('.ai-message-assistant').last();
            if (!this.conversationReadOnly && $lastAssistant.length && this.conversationId && this.conversationId > 0) {
                $lastAssistant.find('.ai-action-summarize').show();
            }
        },

        startReply: function() {
            var $messages = $('#ai-assistant-messages');
            var $message = $('<div class="ai-message ai-message-assistant ai-message-streaming">' +
                '<div class="ai-message-content"></div>' +
                '</div>');
            $messages.append($message);
            this.moveAiChangesSuggestionToEnd();
            this.scrollToBottom();
            return $message;
        },

        startThinking: function(options) {
            options = options || {};
            var $messages = $('#ai-assistant-messages');
            var expandedClass = options.expanded ? ' expanded' : '';
            var expandedAttr = options.expanded ? 'true' : 'false';
            var $thinking = $('<div class="ai-thinking-block' + expandedClass + '">' +
                '<button type="button" class="ai-thinking-toggle" aria-expanded="' + expandedAttr + '">' +
                '<span class="ai-thinking-spinner"></span>' +
                '<span class="ai-thinking-label">Thinking...</span>' +
                '<span class="ai-thinking-toggle-icon" aria-hidden="true">&gt;</span>' +
                '</button>' +
                '<div class="ai-thinking-content"></div>' +
                '</div>');
            $messages.append($thinking);
            this.moveAiChangesSuggestionToEnd();
            this.scrollToBottom();
            return $thinking;
        },

        updateThinking: function($thinking, text) {
            var $content = $thinking.find('.ai-thinking-content');
            $content.text(text);
            this.scrollToBottom();
        },

        finalizeThinking: function($thinking, durationMs) {
            if (!$thinking.find('.ai-thinking-content').text().trim()) {
                $thinking.remove();
                return;
            }
            $thinking.find('.ai-thinking-spinner').hide();
            var durationSec = (durationMs / 1000).toFixed(1);
            $thinking.find('.ai-thinking-label').text('Thought for ' + durationSec + 's');
            $thinking.addClass('ai-thinking-complete');
        },

        addThinkingMessage: function(text, durationMs) {
            text = String(text || '').trim();
            if (!text) {
                return null;
            }

            var $thinking = this.startThinking({ expanded: false });
            this.updateThinking($thinking, text);
            this.finalizeThinking($thinking, durationMs || 0);
            return $thinking;
        },

        updateReply: function($message, text) {
            var $content = $message.find('.ai-message-content');
            $content.html(this.formatContent(text));
            $message.attr('data-raw-content', text);
            this.scrollToBottom();
        },

        finalizeReply: function($message, timestamp) {
            if (!$message.find('.ai-message-content').text().trim()) {
                $message.remove();
                return;
            }
            timestamp = this.normalizeMessageTimestamp(timestamp || $message.attr('data-message-timestamp'));
            if (!timestamp && this.getMessageTimestamp) {
                timestamp = this.getMessageTimestamp();
            }
            if (timestamp) {
                $message.attr('data-message-timestamp', timestamp);
            }
            $message.removeClass('ai-message-streaming');
            if (!$message.find('.ai-message-actions').length) {
                $message.append(this.getMessageActions(timestamp));
            }
            this.updateSummarizeVisibility();
        },

        captureInterruptedReply: function(reason) {
            var $streaming = $('#ai-assistant-messages .ai-message-streaming').last();
            if (!$streaming.length || $streaming.attr('data-interrupted-captured') === '1') {
                return false;
            }

            var content = $streaming.attr('data-raw-content') || $streaming.find('.ai-message-content').text();
            content = $.trim(content || '');
            if (!content) {
                return false;
            }

            var note = '[' + (reason || 'Response interrupted.') + ']';
            if (content.indexOf(note) === -1) {
                content += '\n\n' + note;
            }

            $streaming.attr('data-interrupted-captured', '1');
            var interruptedMessage = this.createStoredMessage
                ? this.createStoredMessage('assistant', content)
                : { role: 'assistant', content: content, _ts: Date.now ? Date.now() : new Date().getTime() };
            this.updateReply($streaming, content);
            this.finalizeReply($streaming, interruptedMessage._ts);
            this.messages.push(interruptedMessage);
            this.conversationDirty = true;
            this.updateTokenCount();
            if (this.updateExportButton) {
                this.updateExportButton();
            }

            return true;
        },

        getImageSearchUrl: function(query, page) {
            var url = new URL('https://api.openverse.org/v1/images/');
            url.searchParams.set('q', query);
            url.searchParams.set('page', page || 1);
            url.searchParams.set('page_size', 12);
            url.searchParams.set('mature', 'false');
            url.searchParams.set('license', 'pdm,cc0');
            url.searchParams.set('excluded_source', 'flickr,inaturalist,wikimedia');
            return url.toString();
        },

        formatImageAttribution: function(image) {
            var parts = [];
            if (image.title) parts.push(image.title);
            if (image.creator) parts.push('by ' + image.creator);
            if (image.license) parts.push(image.license);
            return parts.join(' - ');
        },

        normalizeImageResult: function(raw) {
            raw = raw || {};
            var title = raw.title || '';
            if (typeof title === 'string' && title.toLowerCase().indexOf('file:') === 0) {
                title = title.slice(5);
            }

            var license = raw.license || '';
            if (raw.license_version) {
                license += (license ? ' ' : '') + raw.license_version;
            }

            var image = {
                url: raw.url || '',
                thumbnail: raw.thumbnail || raw.url || '',
                title: title,
                creator: raw.creator || '',
                creator_url: raw.creator_url || '',
                landing_url: raw.foreign_landing_url || raw.url || '',
                foreign_landing_url: raw.foreign_landing_url || '',
                license: license,
                license_url: raw.license_url || '',
                source: raw.source || '',
                width: raw.width ? Number(raw.width) : null,
                height: raw.height ? Number(raw.height) : null
            };

            image.attribution = this.formatImageAttribution(image);
            return image;
        },

        fetchImageResults: function(query, page) {
            var self = this;
            return fetch(this.getImageSearchUrl(query, page), {
                credentials: 'omit'
            }).then(function(response) {
                if (!response.ok) {
                    throw new Error('Search failed');
                }
                return response.json();
            }).then(function(data) {
                return (data.results || []).map(function(result) {
                    return self.normalizeImageResult(result);
                }).filter(function(image) {
                    return !!image.url;
                });
            });
        },

        getPickedImageUploadLimit: function() {
            var config = typeof aiAssistantConfig !== 'undefined' ? aiAssistantConfig : {};
            var limit = Number(config.maxMediaUploadBytes || 0);
            return limit > 0 ? limit : 0;
        },

        getPickedImageUploadUrl: function() {
            if (typeof aiAssistantConfig === 'undefined' || !aiAssistantConfig.restApiUrl) {
                return '';
            }
            return String(aiAssistantConfig.restApiUrl).replace(/\/+$/, '') + '/wp/v2/media';
        },

        getPickedImageFileExtension: function(url, contentType) {
            var mime = String(contentType || '').split(';')[0].toLowerCase();
            var mimeExtensions = {
                'image/jpeg': 'jpg',
                'image/png': 'png',
                'image/gif': 'gif',
                'image/webp': 'webp',
                'image/avif': 'avif',
                'image/bmp': 'bmp',
                'image/heic': 'heic',
                'image/heif': 'heif',
                'image/svg+xml': 'svg'
            };
            var cleanUrl = String(url || '').split('?')[0].split('#')[0];
            var match = cleanUrl.match(/\.([a-z0-9]{2,5})$/i);
            var extension = match ? match[1].toLowerCase() : '';
            var allowedExtensions = {
                jpg: true,
                jpeg: true,
                png: true,
                gif: true,
                webp: true,
                avif: true,
                bmp: true,
                heic: true,
                heif: true,
                svg: true
            };

            if (extension && allowedExtensions[extension]) {
                return extension === 'jpeg' ? 'jpg' : extension;
            }

            return mimeExtensions[mime] || 'jpg';
        },

        getPickedImageMimeType: function(url, contentType) {
            var mime = String(contentType || '').split(';')[0].toLowerCase();
            var extensionTypes = {
                jpg: 'image/jpeg',
                jpeg: 'image/jpeg',
                png: 'image/png',
                gif: 'image/gif',
                webp: 'image/webp',
                avif: 'image/avif',
                bmp: 'image/bmp',
                heic: 'image/heic',
                heif: 'image/heif',
                svg: 'image/svg+xml'
            };

            if (mime.indexOf('image/') === 0) {
                return mime;
            }

            var cleanUrl = String(url || '').split('?')[0].split('#')[0];
            var match = cleanUrl.match(/\.([a-z0-9]{2,5})$/i);
            var extension = match ? match[1].toLowerCase() : '';
            return extensionTypes[extension] || '';
        },

        getPickedImageFileName: function(image, contentType) {
            image = image || {};
            var title = String(image.title || 'openverse-image')
                .replace(/^file:/i, '')
                .replace(/\.[a-z0-9]{2,5}$/i, '');
            var baseName = title
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-+|-+$/g, '')
                .substring(0, 80);

            if (!baseName) {
                baseName = 'openverse-image';
            }

            return baseName + '.' + this.getPickedImageFileExtension(image.url, contentType);
        },

        getPickedImageFileTitle: function(file) {
            var name = String((file && file.name) || '')
                .replace(/^.*[\\/]/, '')
                .trim();
            name = name.replace(/\.[a-z0-9]{2,5}$/i, '');
            return name || 'Uploaded image';
        },

        getShortImageSourceDomain: function(sourceUrl) {
            var raw = String(sourceUrl || '').trim();
            var host = '';
            var match = raw.match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i) ||
                raw.match(/^\/\/([^/?#]+)/);

            if (match) {
                host = match[1];
            } else if (raw) {
                host = raw.split(/[/?#]/)[0];
            }

            host = host
                .replace(/^[^@]+@/, '')
                .replace(/:\d+$/, '')
                .toLowerCase()
                .replace(/^www\./, '');

            if (!host) {
                return 'source';
            }

            var parts = host.split('.').filter(function(part) { return !!part; });
            var disposablePrefixes = {
                asset: true,
                assets: true,
                cdn: true,
                file: true,
                files: true,
                image: true,
                images: true,
                img: true,
                media: true,
                m: true,
                static: true,
                upload: true,
                uploads: true
            };

            while (parts.length > 2 && disposablePrefixes[parts[0]]) {
                parts.shift();
            }

            if (parts.length > 2) {
                var secondLevel = parts[parts.length - 2];
                var topLevel = parts[parts.length - 1];
                var compoundPublicSuffix = topLevel.length === 2 && {
                    ac: true,
                    co: true,
                    com: true,
                    edu: true,
                    gov: true,
                    net: true,
                    org: true
                }[secondLevel];

                return parts.slice(compoundPublicSuffix ? -3 : -2).join('.');
            }

            return parts.join('.') || host;
        },

        isPickedImageFile: function(file) {
            if (!file) {
                return false;
            }
            if (typeof this.isImageFile === 'function' && this.isImageFile(file)) {
                return true;
            }
            if (file.type && String(file.type).indexOf('image/') === 0) {
                return true;
            }
            return /\.(avif|bmp|gif|heic|heif|jpeg|jpg|png|svg|webp)$/i.test(file.name || '');
        },

        getPickedImageFileData: function(file) {
            if (!file) {
                return Promise.reject(new Error('Drop an image file.'));
            }

            var contentType = this.getPickedImageMimeType(file.name || '', file.type || '');
            var limit = this.getPickedImageUploadLimit();

            if (!this.isPickedImageFile(file) || !contentType || contentType.indexOf('image/') !== 0) {
                return Promise.reject(new Error('Drop an image file.'));
            }

            if (!file.size) {
                return Promise.reject(new Error('Selected image was empty.'));
            }

            if (limit && file.size > limit) {
                return Promise.reject(new Error('Selected image is larger than this site allows for uploads.'));
            }

            return Promise.resolve({
                blob: file,
                contentType: contentType,
                filename: this.getPickedImageFileName({
                    title: this.getPickedImageFileTitle(file),
                    url: file.name || ''
                }, contentType)
            });
        },

        getPickedImageMetadata: function(image) {
            image = image || {};
            return {
                title: image.title || '',
                creator: image.creator || '',
                creator_url: image.creator_url || '',
                attribution: image.attribution || this.formatImageAttribution(image),
                license: image.license || '',
                license_url: image.license_url || '',
                source: image.source || '',
                landing_url: image.landing_url || image.foreign_landing_url || image.url || '',
                foreign_landing_url: image.foreign_landing_url || '',
                remote_url: image.url || '',
                width: image.width || null,
                height: image.height || null
            };
        },

        getPickedImageThumbnailUrl: function(attachment, fallback) {
            var details = attachment && attachment.media_details;
            var sizes = details && details.sizes;
            if (sizes) {
                if (sizes.thumbnail && sizes.thumbnail.source_url) {
                    return sizes.thumbnail.source_url;
                }
                if (sizes.medium && sizes.medium.source_url) {
                    return sizes.medium.source_url;
                }
            }
            return (attachment && attachment.source_url) || fallback || '';
        },

        getPickedImageFetchUrls: function(image) {
            image = image || {};
            var urls = [];
            var seen = {};

            [image.url, image.thumbnail].forEach(function(url) {
                url = String(url || '').trim();
                if (!url || seen[url]) {
                    return;
                }
                seen[url] = true;
                urls.push(url);
            });

            return urls;
        },

        fetchPickedImageBlob: function(image, signal, onStatus) {
            var self = this;
            var urls = this.getPickedImageFetchUrls(image);

            if (!urls.length) {
                return Promise.reject(new Error('Selected image has no URL.'));
            }

            var options = { credentials: 'omit' };
            if (signal) {
                options.signal = signal;
            }

            function fetchUrl(index, lastError) {
                if (index >= urls.length) {
                    return Promise.reject(lastError || new Error('Selected image could not be fetched.'));
                }

                if (index > 0 && typeof onStatus === 'function') {
                    onStatus('Full image unavailable. Trying preview image...');
                }

                return fetch(urls[index], options).then(function(response) {
                    if (!response.ok) {
                        throw new Error('Image fetch failed with HTTP ' + response.status + '.');
                    }

                    var responseType = String(response.headers.get('content-type') || '').split(';')[0].toLowerCase();
                    if (responseType &&
                        responseType.indexOf('image/') !== 0 &&
                        responseType !== 'application/octet-stream' &&
                        responseType !== 'binary/octet-stream') {
                        throw new Error('Selected URL did not return an image.');
                    }

                    return response.blob().then(function(blob) {
                        var contentType = self.getPickedImageMimeType(urls[index], blob.type || responseType);
                        var limit = self.getPickedImageUploadLimit();

                        if (!contentType && index > 0) {
                            contentType = 'image/jpeg';
                        }

                        if (!contentType || contentType.indexOf('image/') !== 0) {
                            throw new Error('Selected file is not an image.');
                        }

                        if (!blob.size) {
                            throw new Error('Selected image was empty.');
                        }

                        if (limit && blob.size > limit) {
                            throw new Error('Selected image is larger than this site allows for uploads.');
                        }

                        return {
                            blob: blob,
                            contentType: contentType,
                            filename: self.getPickedImageFileName(image, contentType),
                            sourceUrl: urls[index],
                            usedThumbnailFallback: index > 0
                        };
                    });
                }).catch(function(error) {
                    if (signal && signal.aborted) {
                        throw error;
                    }
                    return fetchUrl(index + 1, error);
                });
            }

            return fetchUrl(0);
        },

        uploadPickedImageToMediaLibrary: function(fileData, image, signal) {
            var uploadUrl = this.getPickedImageUploadUrl();
            var config = typeof aiAssistantConfig !== 'undefined' ? aiAssistantConfig : {};

            if (!uploadUrl) {
                return Promise.reject(new Error('WordPress media upload URL is unavailable.'));
            }
            if (typeof FormData === 'undefined') {
                return Promise.reject(new Error('This browser cannot upload files from the image picker.'));
            }

            var formData = new FormData();
            var title = (image && image.title) || fileData.filename;
            var attribution = image ? (image.attribution || this.formatImageAttribution(image)) : '';
            var headers = {};

            formData.append('file', fileData.blob, fileData.filename);
            if (title) {
                formData.append('title', title);
                formData.append('alt_text', title);
            }
            if (attribution) {
                formData.append('caption', attribution);
            }

            if (config.restApiNonce) {
                headers['X-WP-Nonce'] = config.restApiNonce;
            }

            var options = {
                method: 'POST',
                credentials: 'same-origin',
                headers: headers,
                body: formData
            };
            if (signal) {
                options.signal = signal;
            }

            return fetch(uploadUrl, options).then(function(response) {
                return response.text().then(function(text) {
                    var data = null;
                    try {
                        data = text ? JSON.parse(text) : null;
                    } catch (e) {
                        throw new Error('Media upload returned a non-JSON response.');
                    }

                    if (!response.ok) {
                        throw new Error((data && data.message) || ('Media upload failed with HTTP ' + response.status + '.'));
                    }
                    if (!data || !data.id) {
                        throw new Error('Media upload did not return an attachment ID.');
                    }

                    return data;
                });
            });
        },

        buildPickedImageResult: function(image, attachment, uploadError, options) {
            options = options || {};
            var metadata = this.getPickedImageMetadata(image);
            var localUrl = attachment && (attachment.source_url || attachment.link);
            var result = $.extend({}, metadata, {
                attachment_id: attachment ? Number(attachment.id) : null,
                id: attachment ? Number(attachment.id) : null,
                url: localUrl || metadata.remote_url,
                source_url: localUrl || metadata.remote_url,
                thumbnail: this.getPickedImageThumbnailUrl(attachment, image && image.thumbnail),
                uploaded: !!attachment,
                external: !attachment,
                media: attachment ? {
                    id: Number(attachment.id),
                    link: attachment.link || '',
                    mime_type: attachment.mime_type || '',
                    media_type: attachment.media_type || ''
                } : null
            });

            if (uploadError) {
                result.upload_failed = true;
                result.upload_error = uploadError.message || String(uploadError);
            }

            if (options.usedThumbnailFallback) {
                result.low_resolution = true;
                result.uploaded_from_thumbnail = true;
                result.note = 'low resolution image';
            }

            return result;
        },

        preparePickedImageSelection: function(image, args, onStatus, signal) {
            var self = this;
            var setStatus = typeof onStatus === 'function' ? onStatus : function() {};

            setStatus('Fetching selected image...');

            var selectedFileData = null;

            return this.fetchPickedImageBlob(image, signal, setStatus)
                .then(function(fileData) {
                    selectedFileData = fileData;
                    setStatus('Uploading to Media Library...');
                    return self.uploadPickedImageToMediaLibrary(fileData, image, signal);
                })
                .then(function(attachment) {
                    setStatus('Uploaded to Media Library');
                    return {
                        selection: self.buildPickedImageResult(image, attachment, null, {
                            usedThumbnailFallback: !!(selectedFileData && selectedFileData.usedThumbnailFallback)
                        }),
                        success: true
                    };
                })
                .catch(function(error) {
                    setStatus('Media Library upload failed. Drop a photo here or click the image domain to use its source URL.');
                    return {
                        selection: self.buildPickedImageResult(image, null, error),
                        success: false,
                        can_use_external: true
                    };
                });
        },

        preparePickedImageFileSelection: function(file, onStatus, signal) {
            var self = this;
            var setStatus = typeof onStatus === 'function' ? onStatus : function() {};
            var image = {
                url: '',
                thumbnail: '',
                title: this.getPickedImageFileTitle(file),
                creator: '',
                creator_url: '',
                attribution: '',
                license: '',
                license_url: '',
                source: 'local_upload',
                landing_url: '',
                foreign_landing_url: '',
                width: null,
                height: null
            };

            setStatus('Preparing image upload...');

            return this.getPickedImageFileData(file)
                .then(function(fileData) {
                    setStatus('Uploading dropped image to Media Library...');
                    return self.uploadPickedImageToMediaLibrary(fileData, image, signal);
                })
                .then(function(attachment) {
                    setStatus('Uploaded to Media Library');
                    return {
                        selection: self.buildPickedImageResult(image, attachment),
                        success: true
                    };
                })
                .catch(function(error) {
                    var message = error && error.message ? error.message : String(error || 'Upload failed.');
                    setStatus(message);
                    return {
                        selection: { error: message },
                        success: false
                    };
                });
        },

        getBroaderImageQuery: function(query) {
            var normalized = String(query || '')
                .toLowerCase()
                .replace(/["'`.,;:!?()[\]{}]/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();

            if (!normalized) return '';

            var synonymQuery = normalized
                .replace(/\bpalatschinken\b/g, 'crepe')
                .replace(/\bpalatschinke\b/g, 'crepe')
                .replace(/\bcrêpes?\b/g, 'crepe');

            if (synonymQuery !== normalized && synonymQuery.indexOf('crepe') >= 0) {
                return 'crepe';
            }

            var stopWords = {
                a: true, an: true, and: true, as: true, at: true, by: true, for: true,
                from: true, in: true, of: true, on: true, or: true, the: true, to: true,
                with: true, about: true, image: true, photo: true, picture: true,
                background: true, wallpaper: true, launcher: true, app: true, apps: true,
                beautiful: true, cool: true, detailed: true, high: true, minimal: true,
                modern: true, nice: true, quality: true, realistic: true,
                black: true, blue: true, brown: true, gray: true, green: true, grey: true,
                orange: true, pink: true, purple: true, red: true, white: true, yellow: true
            };
            var words = synonymQuery.split(/\s+/).filter(function(word) {
                return word.length > 2 && !stopWords[word];
            });

            if (words.length > 2) {
                return words.slice(0, 2).join(' ');
            }
            if (words.length === 2) {
                return words[0];
            }
            return '';
        },

        renderImagePicker: function(toolId, args, onSelect) {
            var self = this;
            var query = String((args && args.query) || '').trim();
            var page = 1;
            var done = false;
            var lastFallbackFrom = '';
            var activeSelectionController = null;
            var selectionRun = 0;
            var $card = this.getToolCardElement(toolId);

            if (!$card.length) {
                this.showToolProgress('pick_image', 0, toolId);
                $card = this.getToolCardElement(toolId);
            }

            $card.find('.ai-tool-card-status').text(__('Choose image', 'ai-assistant'));
            $card.find('.ai-tool-card-spinner').hide();
            $card.find('.ai-tool-card-size').hide();
            $card.find('.ai-tool-card-actions').empty();

            var $cardPreview = $card.find('.ai-tool-card-preview').empty();
            var $cardNote = $('<div class="ai-image-picker-card-note"></div>');
            var $cardNoteText = $('<span></span>').text(__('Image picker open', 'ai-assistant'));
            var $reopen = $('<button type="button" class="button button-small ai-image-picker-reopen"></button>').text(__('Open picker', 'ai-assistant'));
            $cardNote.append($cardNoteText, $reopen);
            $cardPreview.append($cardNote);

            var $overlay = $('<div class="ai-image-picker-overlay" role="dialog" aria-modal="true"></div>');
            var $dialog = $('<div class="ai-image-picker-dialog"></div>');
            var $header = $('<div class="ai-image-picker-header"></div>');
            var $headingWrap = $('<div class="ai-image-picker-heading"></div>');
            var $titleText = $('<strong></strong>').text(__('Choose image', 'ai-assistant'));
            var $subtitle = $('<span></span>').text(args && args.purpose ? args.purpose : __('Pick one result to continue', 'ai-assistant'));
            var $close = $('<button type="button" class="ai-image-picker-close">&times;</button>')
                .attr('aria-label', __('Cancel image selection', 'ai-assistant'));
            var $picker = $('<div class="ai-image-picker"></div>');
            var $controls = $('<div class="ai-image-picker-controls"></div>');
            var $input = $('<input type="search" class="ai-image-picker-query">')
                .attr('placeholder', __('Search images', 'ai-assistant'))
                .val(query);
            var $search = $('<button type="button" class="button button-small ai-image-picker-search"></button>').text(__('Search', 'ai-assistant'));
            var $more = $('<button type="button" class="button button-small ai-image-picker-more"></button>').text(__('More', 'ai-assistant')).prop('hidden', true);
            var $cancel = $('<button type="button" class="button button-small ai-image-picker-cancel"></button>').text(__('Cancel', 'ai-assistant'));
            var $upload = $('<div class="ai-image-picker-upload" tabindex="0"></div>');
            var $uploadText = $('<span class="ai-image-picker-upload-text"></span>').text(__('Drop a photo here', 'ai-assistant'));
            var $browse = $('<button type="button" class="button button-small ai-image-picker-browse"></button>').text(__('Choose file', 'ai-assistant'));
            var $fileInput = $('<input type="file" class="ai-image-picker-file-input" accept="image/*">').attr('aria-label', __('Choose image file', 'ai-assistant'));
            var $status = $('<div class="ai-image-picker-status" aria-live="polite"></div>');
            var $grid = $('<div class="ai-image-picker-grid"></div>');

            $headingWrap.append($titleText, $subtitle);
            $header.append($headingWrap, $close);
            $controls.append($input, $search, $more, $cancel);
            $upload.append($uploadText, $browse, $fileInput);
            $picker.append($controls, $upload, $status, $grid);
            $dialog.append($header, $picker);
            $overlay.append($dialog);
            $('body').append($overlay);

            $input.trigger('focus');

            function finish(selection, success) {
                if (done) return;
                done = true;
                if (activeSelectionController) {
                    activeSelectionController.abort();
                    activeSelectionController = null;
                }
                $overlay.remove();
                $cardPreview.empty();
                onSelect(selection, success !== false);
            }

            function setSelectionBusy(busy) {
                $grid.find('.ai-image-result').toggleClass('is-disabled', busy);
                $grid.find('.ai-image-result-select, .ai-image-result-source').prop('disabled', busy);
                $search.prop('disabled', busy);
                $more.prop('disabled', busy);
                $input.prop('disabled', busy);
                $browse.prop('disabled', busy);
                $upload.toggleClass('is-uploading', busy);
            }

            function hasDraggedFiles(e) {
                if (typeof self.hasFileDrag === 'function') {
                    return self.hasFileDrag(e);
                }

                var dataTransfer = e.originalEvent && e.originalEvent.dataTransfer;
                if (!dataTransfer || !dataTransfer.types) {
                    return false;
                }

                for (var i = 0; i < dataTransfer.types.length; i++) {
                    if (dataTransfer.types[i] === 'Files') {
                        return true;
                    }
                }

                return false;
            }

            function firstImageFile(fileList) {
                var files = Array.prototype.slice.call(fileList || []);
                for (var i = 0; i < files.length; i++) {
                    if (self.isPickedImageFile(files[i])) {
                        return files[i];
                    }
                }
                return null;
            }

            function selectLocalFile(file) {
                if (done) return;

                if (!file) {
                    $status.text(__('Drop an image file.', 'ai-assistant'));
                    return;
                }

                if (activeSelectionController) {
                    activeSelectionController.abort();
                    activeSelectionController = null;
                }

                var runId = ++selectionRun;
                $grid.find('.ai-image-result').removeClass('is-selected');
                setSelectionBusy(true);
                activeSelectionController = typeof AbortController !== 'undefined'
                    ? new AbortController()
                    : null;

                self.preparePickedImageFileSelection(file, function(message) {
                    $status.text(message);
                }, activeSelectionController ? activeSelectionController.signal : null).then(function(outcome) {
                    if (done || runId !== selectionRun) return;
                    activeSelectionController = null;
                    setSelectionBusy(false);

                    if (outcome.success) {
                        finish(outcome.selection, true);
                        return;
                    }

                    $input.prop('disabled', false).trigger('focus');
                });
            }

            function selectSourceUrl(image) {
                if (done || !image || !image.url) return;

                if (activeSelectionController) {
                    activeSelectionController.abort();
                    activeSelectionController = null;
                }

                finish(self.buildPickedImageResult(image, null), true);
            }

            function renderResults(results, append) {
                if (!append) {
                    $grid.empty();
                }

                results.forEach(function(image) {
                    var sourceUrl = image.url || '';
                    var $result = $('<div class="ai-image-result"></div>');
                    var $select = $('<button type="button" class="ai-image-result-select"></button>');
                    var $thumb = $('<span class="ai-image-result-thumb"></span>');
                    var $meta = $('<span class="ai-image-result-meta"></span>');
                    var $title = $('<span class="ai-image-result-title"></span>').text(image.title || 'Untitled');
                    var details = [image.creator, image.license].filter(function(part) { return !!part; }).join(' - ');
                    var $details = $('<span class="ai-image-result-details"></span>').text(details);
                    var $source = $('<button type="button" class="ai-image-result-source"></button>')
                        .text(self.getShortImageSourceDomain(sourceUrl))
                        .attr('title', 'Use source URL: ' + sourceUrl);

                    if (image.thumbnail || image.url) {
                        $thumb.append($('<img>').attr({
                            src: image.thumbnail || image.url,
                            alt: image.title || ''
                        }));
                    }

                    $meta.append($title, $details);
                    $select.append($thumb, $meta);
                    $result.append($select, $source);
                    $select.on('click', function() {
                        $grid.find('.ai-image-result').removeClass('is-selected');
                        $result.addClass('is-selected');
                        setSelectionBusy(true);
                        var runId = ++selectionRun;
                        activeSelectionController = typeof AbortController !== 'undefined'
                            ? new AbortController()
                            : null;
                        self.preparePickedImageSelection(image, args, function(message) {
                            $status.text(message);
                        }, activeSelectionController ? activeSelectionController.signal : null).then(function(outcome) {
                            if (done) return;
                            if (runId !== selectionRun) return;
                            activeSelectionController = null;

                            if (outcome.success) {
                                finish(outcome.selection, true);
                                return;
                            }

                            setSelectionBusy(false);
                            $result.removeClass('is-selected');
                            $input.prop('disabled', false).trigger('focus');
                        });
                    });
                    $source.on('click', function() {
                        selectSourceUrl(image);
                    });
                    $grid.append($result);
                });
            }

            function searchImages(nextPage) {
                if (done) return;

                var nextQuery = $input.val().trim();
                if (!nextQuery) {
                    $status.text(__('Enter a search term.', 'ai-assistant'));
                    return;
                }

                if (nextPage) {
                    page++;
                } else {
                    page = 1;
                    $grid.empty();
                }

                $status.text(__('Searching...', 'ai-assistant'));
                $search.prop('disabled', true);
                $more.prop('disabled', true);

                self.fetchImageResults(nextQuery, page).then(function(results) {
                    if (done) return;

                    if (!nextPage && results.length === 0) {
                        var broaderQuery = self.getBroaderImageQuery(nextQuery);
                        if (broaderQuery && broaderQuery !== nextQuery && lastFallbackFrom !== nextQuery) {
                            lastFallbackFrom = nextQuery;
                            page = 1;
                            $input.val(broaderQuery);
                            /* translators: %s: Broader image search query. */
                            $status.text(sprintf(__('Trying broader search: %s', 'ai-assistant'), broaderQuery));
                            $more.prop('hidden', true);

                            return self.fetchImageResults(broaderQuery, page).then(function(broaderResults) {
                                if (done) return;
                                renderResults(broaderResults, false);
                                if (broaderResults.length > 0) {
                                    $status.text('');
                                    $more.prop('hidden', false);
                                } else {
                                    $status.text(__('No images found.', 'ai-assistant'));
                                }
                            });
                        }
                    }

                    renderResults(results, nextPage);
                    if (results.length > 0) {
                        $status.text('');
                        $more.prop('hidden', false);
                    } else {
                        $status.text(nextPage ? __('No more images.', 'ai-assistant') : __('No images found.', 'ai-assistant'));
                        if (!nextPage) {
                            $more.prop('hidden', true);
                        }
                    }
                }).catch(function() {
                    if (!done) {
                        $status.text(__('Image search failed.', 'ai-assistant'));
                    }
                }).then(function() {
                    if (!done) {
                        $search.prop('disabled', false);
                        $more.prop('disabled', false);
                    }
                    self.scrollToBottom();
                });
            }

            $search.on('click', function() {
                searchImages(false);
            });

            $more.on('click', function() {
                searchImages(true);
            });

            $browse.on('click', function(e) {
                e.preventDefault();
                if (!$browse.prop('disabled')) {
                    $fileInput.trigger('click');
                }
            });

            $fileInput.on('change', function() {
                selectLocalFile(firstImageFile(this.files));
                this.value = '';
            });

            $cancel.on('click', function() {
                $status.text(__('Cancelled', 'ai-assistant'));
                finish({ cancelled: true, message: 'User cancelled image selection' });
            });

            $close.on('click', function() {
                $status.text(__('Cancelled', 'ai-assistant'));
                finish({ cancelled: true, message: 'User cancelled image selection' });
            });

            $reopen.on('click', function() {
                $overlay.show();
                $input.trigger('focus');
            });

            $overlay.on('keydown', function(e) {
                if (e.which === 27) {
                    e.preventDefault();
                    finish({ cancelled: true, message: 'User cancelled image selection' });
                }
            });

            $dialog.on('dragenter dragover', function(e) {
                if (!hasDraggedFiles(e)) {
                    return;
                }
                e.preventDefault();
                e.stopPropagation();
                $upload.addClass('is-drag-over');
                if (e.originalEvent && e.originalEvent.dataTransfer) {
                    e.originalEvent.dataTransfer.dropEffect = 'copy';
                }
            });

            $dialog.on('dragleave', function(e) {
                if (!hasDraggedFiles(e)) {
                    return;
                }
                var related = e.relatedTarget || (e.originalEvent && e.originalEvent.relatedTarget);
                if (!related || !$.contains($dialog[0], related)) {
                    $upload.removeClass('is-drag-over');
                }
            });

            $dialog.on('drop', function(e) {
                if (!hasDraggedFiles(e)) {
                    return;
                }
                e.preventDefault();
                e.stopPropagation();
                $upload.removeClass('is-drag-over');

                var files = e.originalEvent && e.originalEvent.dataTransfer
                    ? e.originalEvent.dataTransfer.files
                    : null;
                selectLocalFile(firstImageFile(files));
            });

            $input.on('keydown', function(e) {
                if (e.which === 13) {
                    e.preventDefault();
                    searchImages(false);
                } else if (e.which === 27) {
                    e.preventDefault();
                    finish({ cancelled: true, message: 'User cancelled image selection' });
                }
            });

            searchImages(false);
        },

        renderPickedImageOutput: function($card, output) {
            if (!output) return false;

            if (output.cancelled) {
                $card.append($('<div class="ai-tool-output ai-picked-image-output"></div>').text('No image selected.'));
                return true;
            }

            if (!output.url) return false;

            var $output = $('<div class="ai-tool-output ai-picked-image-output"></div>');
            var $summary = $('<div class="ai-picked-image-summary"></div>');
            var $meta = $('<div class="ai-picked-image-meta"></div>');
            var $title = $('<strong></strong>').text(output.title || __('Selected image', 'ai-assistant'));
            var detailsParts = [];
            if (output.attachment_id) {
                /* translators: %s: Media attachment ID. */
                detailsParts.push(sprintf(__('Attachment #%s', 'ai-assistant'), output.attachment_id));
            } else if (output.external) {
                detailsParts.push(__('External URL', 'ai-assistant'));
            }
            if (output.creator) detailsParts.push(output.creator);
            if (output.license) detailsParts.push(output.license);
            if (output.note) detailsParts.push(output.note);
            var details = detailsParts.join(' - ');
            var $details = $('<span></span>').text(details);
            var $link = $('<a target="_blank" rel="noopener noreferrer"></a>').text(__('Open image', 'ai-assistant')).attr('href', output.source_url || output.url || output.landing_url);

            if (output.thumbnail || output.url) {
                $summary.append($('<img>').attr({
                    src: output.thumbnail || output.url,
                    alt: output.title || ''
                }));
            }

            $meta.append($title, $details, $link);
            $summary.append($meta);
            $output.append($summary);
            $card.append($output);
            return true;
        },

        getToolResultDisplay: function(toolName, output) {
            if (output === undefined || output === null) return;

            if (typeof output !== 'object') {
                var scalarText = String(output);
                return {
                    text: scalarText,
                    language: this.inferToolResultLanguage(toolName, output, scalarText),
                    label: 'Result'
                };
            }

            if (toolName === 'read_file' && typeof output.content === 'string') {
                return {
                    text: output.content,
                    language: this.getLanguageFromPath ? this.getLanguageFromPath(output.path || '') : null,
                    label: 'Content'
                };
            }

            if (toolName === 'inspect_tool_result') {
                if (typeof output.content === 'string') {
                    var inspectedText = output.content || output.instruction || 'No content returned.';
                    var isLineExcerpt = output.content_format === 'line_excerpt' || (output.search && output.line_start !== undefined && output.line_end !== undefined);
                    return {
                        text: inspectedText,
                        language: isLineExcerpt ? null : (output.content && this.inferToolResultLanguage ? this.inferToolResultLanguage(toolName, output, inspectedText) : null),
                        label: output.match_found === false ? 'Inspection result' : (isLineExcerpt ? 'Inspected excerpt' : (output.search ? 'Inspected match' : 'Inspected content'))
                    };
                }
                if (typeof output.content_preview === 'string') {
                    return {
                        text: output.content_preview,
                        language: this.inferToolResultLanguage ? this.inferToolResultLanguage(toolName, output, output.content_preview) : null,
                        label: output.search ? 'Inspected match preview' : 'Inspected preview'
                    };
                }
                if (output.item !== undefined) {
                    return {
                        text: typeof output.item === 'string' ? output.item : JSON.stringify(output.item, null, 2),
                        language: typeof output.item === 'string' ? null : 'json',
                        label: 'Inspected item'
                    };
                }
                if (output.value !== undefined) {
                    return {
                        text: typeof output.value === 'string' ? output.value : JSON.stringify(output.value, null, 2),
                        language: typeof output.value === 'string' ? null : 'json',
                        label: 'Inspected value'
                    };
                }
                if (output.instruction && output._truncated) {
                    return {
                        text: 'This inspection result was available while the conversation was running. The saved conversation contains only the compacted inspection metadata that was sent back to the model, while the original cached result lived in the browser session and was not restored when this conversation was loaded.',
                        language: null,
                        label: 'Stored inspection summary'
                    };
                }
                if (output.error || output.instruction) {
                    return {
                        text: output.error || output.instruction,
                        language: null,
                        label: 'Inspection result'
                    };
                }
            }

            if (toolName === 'delegate' && output.summary) {
                return {
                    text: this.formatDelegateResultDisplay(output),
                    language: 'markdown',
                    label: 'Delegate report',
                    lineNumbers: false
                };
            }

            if (toolName === 'navigate') return;

            var outputText = '';
            var language = null;
            if (output.ability !== undefined && output.success !== undefined) {
                var r = output.result;
                if (r !== null && r !== undefined) {
                    if (typeof r === 'string') {
                        outputText = r;
                    } else {
                        outputText = JSON.stringify(r, null, 2);
                        language = 'json';
                    }
                } else {
                    outputText = JSON.stringify(output, null, 2);
                    language = 'json';
                }
            } else {
                if (output.output !== undefined && output.output !== null) {
                    outputText += typeof output.output === 'string' ? output.output : JSON.stringify(output.output, null, 2);
                }
                if (output.result !== undefined && output.result !== null) {
                    var rs;
                    if (typeof output.result === 'string') {
                        rs = output.result;
                    } else {
                        rs = JSON.stringify(output.result, null, 2);
                        if (!outputText) {
                            language = 'json';
                        }
                    }
                    if (outputText) outputText += '\n';
                    outputText += rs;
                }
                if (!outputText.trim() && typeof output === 'object') {
                    outputText = JSON.stringify(output, null, 2);
                    language = 'json';
                }
            }

            if (!outputText.trim()) return null;

            return {
                text: outputText,
                language: language || this.inferToolResultLanguage(toolName, output, outputText),
                label: 'Result'
            };
        },

        formatDelegateToolCallInput: function(input) {
            if (!input || typeof input !== 'object' || Object.keys(input).length === 0) {
                return '';
            }

            var text;
            try {
                text = JSON.stringify(input);
            } catch (e) {
                text = String(input);
            }

            if (text.length > 180) {
                text = text.substring(0, 177) + '...';
            }

            return text;
        },

        formatDelegateResultDisplay: function(output) {
            var lines = [];
            var omitted = output.omitted || {};
            var toolCalls = Array.isArray(output.tool_calls) ? output.tool_calls : [];
            var sources = Array.isArray(output.sources) ? output.sources : [];
            var availableTools = Array.isArray(output.available_tools) ? output.available_tools : [];

            lines.push('Task: ' + (output.task_type || 'delegate'));
            if (availableTools.length) {
                lines.push('Available subagent tools: ' + availableTools.join(', '));
            }
            if (output.max_rounds) {
                lines.push('Tool round budget: ' + output.max_rounds);
            }
            lines.push('Hidden tool calls: ' + (omitted.tool_result_count !== undefined ? omitted.tool_result_count : toolCalls.length));
            lines.push('Round limit reached: ' + (omitted.round_limit_reached ? 'yes' : 'no'));
            if (omitted.final_synthesis) {
                lines.push('Final synthesis: yes');
            }

            if (toolCalls.length) {
                lines.push('');
                lines.push('Tool calls:');
                toolCalls.forEach(function(toolCall) {
                    var input = this.formatDelegateToolCallInput(toolCall.input);
                    lines.push('- ' + toolCall.name + (input ? ' ' + input : '') + ' ' + (toolCall.success ? 'ok' : 'failed'));
                }, this);
            }

            if (sources.length) {
                lines.push('');
                lines.push('Sources:');
                sources.forEach(function(source) {
                    lines.push('- ' + (source.type ? source.type + ': ' : '') + (source.label || source.id || 'source'));
                });
            }

            lines.push('');
            lines.push('Report:');
            lines.push(output.summary || '');

            return lines.join('\n');
        },

        inferToolResultLanguage: function(toolName, output, outputText) {
            var text = String(outputText || '').trim();

            if (this.isJsonLikeText(text)) {
                return 'json';
            }

            if (toolName === 'read_file' && output && output.path && this.getLanguageFromPath) {
                return this.getLanguageFromPath(output.path);
            }

            if (toolName === 'get_page_snippet' || toolName === 'get_page_html' || /^<!doctype html/i.test(text) || /^<html[\s>]/i.test(text)) {
                return 'htmlmixed';
            }

            if (/^(select|show|describe|desc)\s/i.test(text)) {
                return 'sql';
            }

            return null;
        },

        isJsonLikeText: function(text) {
            text = String(text || '').trim();
            if (!text || ['{', '['].indexOf(text.charAt(0)) < 0) {
                return false;
            }

            try {
                JSON.parse(text);
                return true;
            } catch (e) {
                return false;
            }
        },

        isAiChangesAwareTool: function(toolName, input) {
            if (['read_file', 'write_file', 'edit_file', 'delete_file'].indexOf(toolName) >= 0) {
                return true;
            }

            input = input || {};
            return (
                (toolName === 'ability' || toolName === 'execute_ability') &&
                (input.ability === 'ai/create-wp-app' || input.ability === 'create-wp-app')
            );
        },

        getAiChangesUrlForRoot: function(root) {
            root = String(root || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
            if (!root) {
                return '';
            }

            var config = typeof aiAssistantConfig !== 'undefined' ? aiAssistantConfig : {};
            var baseUrl = config.aiChangesUrl || ((config.adminUrl || '/wp-admin/') + 'tools.php?page=ai-changes');
            var separator = baseUrl.indexOf('?') === -1 ? '?' : '&';

            return baseUrl + separator + 'plugin=' + encodeURIComponent(root);
        },

        getAiChangesMetadataFromToolResult: function(output) {
            if (!output || typeof output !== 'object') {
                return null;
            }

            if (output.ai_changes && typeof output.ai_changes === 'object') {
                return output.ai_changes;
            }

            if (output.file_result && typeof output.file_result === 'object') {
                var fileResultMetadata = this.getAiChangesMetadataFromToolResult(output.file_result);
                if (fileResultMetadata) {
                    return fileResultMetadata;
                }
            }

            if (output.result && typeof output.result === 'object') {
                return this.getAiChangesMetadataFromToolResult(output.result);
            }

            return null;
        },

        getAiChangesRootFromToolCall: function(toolName, input, output) {
            if (!this.isAiChangesAwareTool(toolName, input)) {
                return '';
            }

            var metadata = this.getAiChangesMetadataFromToolResult(output);
            return metadata && typeof metadata.root === 'string' ? metadata.root : '';
        },

        moveAiChangesSuggestionToEnd: function() {
            var $suggestion = $('#ai-assistant-ai-changes-suggestion');
            if ($suggestion.length) {
                var $container = this.getAiChangesSuggestionContainer();
                var isMerged = $container.attr && $container.attr('id') === 'ai-assistant-area-suggestion';
                if ($container.attr && $container.attr('id') === 'ai-assistant-area-suggestion') {
                    $('#ai-assistant-messages').append($container);
                }
                $container.append($suggestion);
                this.updateAiChangesSuggestionMergeState($suggestion, isMerged);
            }
        },

        getAiChangesSuggestionContainer: function() {
            var $areaSuggestion = $('#ai-assistant-area-suggestion');
            if ($areaSuggestion.length && (!$areaSuggestion.is || $areaSuggestion.is(':visible'))) {
                return $areaSuggestion;
            }

            var $messages = $('#ai-assistant-messages');
            return $messages.length ? $messages : $('.ai-assistant-chat-container').last();
        },

        ensureAiChangesSuggestion: function($container) {
            var $suggestion = $('#ai-assistant-ai-changes-suggestion');
            if ($suggestion.length) {
                return $suggestion;
            }

            $container = $container && $container.length ? $container : this.getAiChangesSuggestionContainer();
            $suggestion = $('<span id="ai-assistant-ai-changes-suggestion" class="ai-assistant-area-suggestion ai-assistant-ai-changes-suggestion" role="status" aria-live="polite" hidden></span>');
            $container.append($suggestion);
            return $suggestion;
        },

        updateAiChangesSuggestionMergeState: function($suggestion, isMerged) {
            if (!$suggestion || !$suggestion.length) {
                return;
            }

            var $link = $suggestion.find('#ai-assistant-ai-changes-link');
            if (!$link.length) {
                return;
            }

            var href = $link.attr('href') || '';
            var target = $link.attr('target') || '';
            var rel = $link.attr('rel') || '';
            var label = $link.text() || 'View changed files';

            $suggestion.empty();
            if (isMerged) {
                $suggestion.text(' ');
            }

            $link = $('<a id="ai-assistant-ai-changes-link" class="ai-assistant-ai-changes-link"></a>')
                .attr('href', href)
                .text(label);
            if (target) {
                $link.attr('target', target);
            }
            if (rel) {
                $link.attr('rel', rel);
            }

            $suggestion.append($link);
            if (isMerged) {
                $suggestion.append('.');
            }
        },

        renderAiChangesSuggestion: function(metadata) {
            metadata = metadata || {};
            var root = typeof metadata.root === 'string' ? metadata.root : '';
            var url = typeof metadata.url === 'string' && metadata.url
                ? metadata.url
                : this.getAiChangesUrlForRoot(root);
            var links = Array.isArray(metadata.links) ? metadata.links.filter(function(link) {
                return link && typeof link.url === 'string' && link.url;
            }) : [];
            var overviewLink = links.find(function(link) {
                return (link.key || '') === 'overview';
            }) || null;
            var link = overviewLink || {
                url: url,
                open_in_current_window: metadata.open_in_current_window
            };

            if (!link.url) {
                return;
            }

            var applyLinkTarget = function($link, item) {
                if (!item.open_in_current_window && !metadata.open_in_current_window) {
                    $link
                        .attr('target', '_blank')
                        .attr('rel', 'noopener noreferrer');
                }
            };
            var $container = this.getAiChangesSuggestionContainer();
            var $suggestion = this.ensureAiChangesSuggestion($container);
            $suggestion.empty();

            var $link = $('<a id="ai-assistant-ai-changes-link" class="ai-assistant-ai-changes-link"></a>')
                .attr('href', link.url)
                .text(__('View changed files', 'ai-assistant'));
            applyLinkTarget($link, link);
            $suggestion.append($link);

            $suggestion.prop('hidden', false);
            this.moveAiChangesSuggestionToEnd();
        },

        showAiChangesSuggestion: function(toolName, input, output) {
            if (!this.isAiChangesAwareTool(toolName, input || {})) {
                return;
            }

            var metadata = this.getAiChangesMetadataFromToolResult(output || {});
            var root = metadata && typeof metadata.root === 'string' ? metadata.root : '';
            if (!root) {
                return;
            }

            var url = metadata && typeof metadata.url === 'string' && metadata.url
                ? metadata.url
                : this.getAiChangesUrlForRoot(root);
            if (!url) {
                return;
            }

            metadata.url = url;
            this.renderAiChangesSuggestion(metadata);
        },

        showCurrentAiChangesSuggestion: function() {
            var config = typeof aiAssistantConfig !== 'undefined' ? aiAssistantConfig : {};
            var metadata = config.currentAiChanges;
            if (!metadata || typeof metadata !== 'object') {
                return;
            }

            this.renderAiChangesSuggestion($.extend({
                link_text: __('View changed files', 'ai-assistant'),
                open_in_current_window: true
            }, metadata));
        },

        wasToolResultTruncatedForLlm: function(output) {
            if (!output || typeof output !== 'object') {
                return false;
            }

            if (output.returned_to_llm_truncated === true) {
                return true;
            }

            if (output._ai_assistant_compacted) {
                return true;
            }

            return !!(
                output.inspect_tool_result &&
                this.isCompactedToolResultValue &&
                this.isCompactedToolResultValue(output, 0)
            );
        },

        renderToolResultOutput: function($card, toolName, output, input) {
            if (output === undefined || output === null) return;
            if (toolName === 'navigate') return;
            this.showAiChangesSuggestion(toolName, input || {}, output);
            if (toolName === 'pick_image' && this.renderPickedImageOutput($card, output)) {
                return;
            }
            if (toolName === 'rest_api') {
                this.renderRestApiResultLinks($card, output);
            }
            if (toolName === 'suggest_patch_assistant') {
                this.renderPatchAssistantInstallLinks($card, output);
            }

            var display = this.getToolResultDisplay(toolName, output);
            if (!display || !display.text || !display.text.trim()) return;

            var outputText = display.text;
            var lineCount = (outputText.match(/\n/g) || []).length + 1;
            var autoExpand = lineCount <= 10 && toolName !== 'db_query';
            var summaryLabel = this.getToolResultSummaryLabel(lineCount, outputText, this.wasToolResultTruncatedForLlm(output));
            var $output = $('<div class="ai-tool-output">' +
                '<div class="ai-action-preview' + (autoExpand ? ' expanded' : '') + '" data-language="' + this.escapeHtml(display.language || '') + '">' +
                '<button type="button" class="ai-action-preview-toggle">' +
                '<span class="ai-action-preview-icon" aria-hidden="true">&gt;</span>' +
                this.escapeHtml(display.label || 'Result') + ' (' + this.escapeHtml(summaryLabel) + ')' +
                '</button>' +
                '<div class="ai-action-preview-content"><pre class="ai-code-preview"></pre></div>' +
                '</div></div>');
            var $pre = $output.find('.ai-code-preview');
            if (display.language && typeof this.highlightCode === 'function') {
                this.highlightCode($pre[0], outputText, display.language, !!display.isEdit, {
                    lineNumbers: display.lineNumbers !== false
                });
            } else {
                $pre.text(outputText);
            }
            $card.append($output);
        },

        renderRestApiResultLinks: function($card, output) {
            if (!output || typeof output !== 'object') return;

            var editUrl = output.edit_url || output.editUrl || '';
            var viewUrl = output.view_url || output.link || '';
            if (!editUrl && !viewUrl) return;

            var $links = $('<div class="ai-tool-result-links"></div>');
            if (editUrl) {
                $links.append($('<a target="_blank" rel="noopener noreferrer"></a>').text(__('Edit', 'ai-assistant')).attr('href', editUrl));
            }
            if (viewUrl) {
                $links.append($('<a target="_blank" rel="noopener noreferrer"></a>').text(__('View', 'ai-assistant')).attr('href', viewUrl));
            }
            $card.append($links);
        },

        renderPatchAssistantInstallLinks: function($card, output) {
            if (!output || typeof output !== 'object') return;

            var links = [
                { key: 'zipUrl', label: 'Download Patch Assistant ZIP' },
                { key: 'uploadUrl', label: 'Open Plugins > Add New' },
            ];
            var $links = $('<div class="ai-tool-result-links ai-patch-assistant-install-links"></div>');
            if (output.playground && output.playgroundBlueprintUrl) {
                $links.append($('<button type="button" class="button ai-patch-assistant-playground-install"></button>')
                    .attr('data-blueprint-url', output.playgroundBlueprintUrl)
                    .text('Install Patch Assistant in this Playground'));
            }
            links.forEach(function(link) {
                if (!output[link.key]) return;
                $links.append($('<a target="_blank" rel="noopener noreferrer"></a>')
                    .attr('href', output[link.key])
                    .text(link.label));
            });
            if ($links.children().length) {
                $card.append($links);
            }
        },

        requestPatchAssistantPlaygroundInstall: function(blueprintUrl) {
            if (!blueprintUrl || !window.parent || window.parent === window) return false;

            var target = window.parent;
            try {
                while (target.parent !== target) {
                    void target.document;
                    target = target.parent;
                }
            } catch (e) {}

            try {
                var targetOrigin = '*';
                try {
                    if (target.location && target.location.origin) {
                        targetOrigin = target.location.origin;
                    }
                } catch (e) {}

                target.postMessage({
                    type: 'relay',
                    relayType: 'install-blueprint',
                    blueprintUrl: blueprintUrl,
                    requestId: 'ai-assistant-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
                }, targetOrigin);
                return true;
            } catch (e) {
                return false;
            }
        },

        addToolUseMessage: function(toolName, input, $container, result) {
            var self = this;
            var $messages = $container || $('#ai-assistant-messages');
            var description = this.getActionDescription(toolName, input || {});
            var summaryName = this.getToolSummaryName({ name: toolName, input: input || {} });

            var $card = $('<div class="ai-tool-card ai-tool-card-completed">' +
                '<div class="ai-tool-card-header">' +
                '<span class="ai-tool-card-name">' + this.escapeHtml(toolName) + '</span>' +
                '<span class="ai-tool-card-status">' + this.escapeHtml(__('Completed', 'ai-assistant')) + '</span>' +
                '</div>' +
                '<div class="ai-tool-card-desc">' + this.escapeHtml(description) + '</div>' +
                '<div class="ai-tool-card-preview"></div>' +
                '</div>');
            $card.attr('data-tool-summary-name', summaryName);

            // Add input preview if available
            var preview = this.getActionContentPreview(toolName, input || {});
            if (preview) {
                var previewLabel = preview.isEdit ? 'Show changes' : 'Show content';
                var contentStr = typeof preview.content === 'string' ? preview.content : String(preview.content || '');
                contentStr = contentStr.trim();
                var lineCount = (contentStr.match(/\n/g) || []).length + 1;
                var autoExpand = lineCount <= 5;
                var previewHtml = '<div class="ai-action-preview' + (autoExpand ? ' expanded' : '') + '"' +
                    ' data-language="' + (preview.language || '') + '"' +
                    ' data-is-edit="' + (preview.isEdit ? '1' : '0') + '">' +
                    '<button type="button" class="ai-action-preview-toggle">' +
                    '<span class="ai-action-preview-icon" aria-hidden="true">&gt;</span>' +
                    previewLabel + ' (' + lineCount + ' line' + (lineCount !== 1 ? 's' : '') + ')</button>' +
                    '<div class="ai-action-preview-content"><pre class="ai-code-preview"></pre></div>' +
                    '</div>';
                $card.find('.ai-tool-card-preview').html(previewHtml);
                this.highlightCode($card.find('.ai-code-preview')[0], contentStr, preview.language, preview.isEdit);
            }

            // Add result output
            if (result !== undefined) {
                this.renderToolResultOutput($card, toolName, result, input || {});
            }

            $messages.append($card);
            this.moveAiChangesSuggestionToEnd();
        },

        toolGroupLabel: function(toolUses) {
            return this.toolGroupLabelFromEntries(toolUses || []);
        },

        addToolUseGroup: function(toolUses) {
            var self = this;
            var $messages = $('#ai-assistant-messages');
            var groupId = 'tool-history-' + (++this.toolCardsGroupCounter);
            var label = sprintf(__('%s - complete', 'ai-assistant'), this.toolGroupLabel(toolUses || []));
            var $group = $('<details class="ai-tool-cards-group ai-tool-cards-complete" data-tool-group-id="' + this.escapeAttribute(groupId) + '">' +
                '<summary class="ai-tool-cards-summary">' + this.escapeHtml(label) + '</summary>' +
                '</details>');

            $messages.append($group);
            toolUses.forEach(function(tu) {
                self.addToolUseMessage(tu.name, tu.input, $group, tu.result);
            });
            this.moveAiChangesSuggestionToEnd();
        },

        formatContent: function(content) {
            if (!content) return '';

            var self = this;
            var codeBlocks = [];
            var tables = [];

            content = String(content).replace(/\r\n?/g, '\n').replace(/\s+$/, '');

            content = content.replace(/```([\w-]+)?[^\S\n]*\n([\s\S]*?)```/g, function(match, lang, code) {
                var token = '@@AI_ASSISTANT_CODE_BLOCK_' + codeBlocks.length + '@@';
                codeBlocks.push(
                    '<pre><code class="language-' + self.escapeHtml(lang || '') + '">' +
                    self.escapeHtml(code.replace(/^\n+|\n+$/g, '')) +
                    '</code></pre>'
                );
                return '\n\n' + token + '\n\n';
            });

            // Parse tables before inline formatting can introduce pipes in HTML attributes.
            var lines = content.split('\n');
            for (var i = 0; i < lines.length - 1; i++) {
                var headers = this.splitMarkdownTableRow(lines[i]);
                var separators = this.splitMarkdownTableRow(lines[i + 1]);
                if (lines[i].indexOf('|') === -1 || headers.length !== separators.length ||
                    !separators.every(function(cell) { return /^:?-{3,}:?$/.test(cell); })) continue;

                var alignments = separators.map(function(cell) {
                    return /^:.*:$/.test(cell) ? 'center' : /:$/.test(cell) ? 'right' : /^:/.test(cell) ? 'left' : '';
                });
                function renderRow(cells, tag) {
                    return '<tr>' + headers.map(function(header, column) {
                        var cell = self.formatContent(cells[column] || '').replace(/^<p>|<\/p>$/g, '');
                        var style = alignments[column] ? ' style="text-align:' + alignments[column] + '"' : '';
                        return '<' + tag + style + '>' + cell + '</' + tag + '>';
                    }).join('') + '</tr>';
                }
                var table = '<div class="ai-markdown-table"><table><thead>' + renderRow(headers, 'th') + '</thead><tbody>';
                var end = i + 2;
                while (end < lines.length && lines[end].trim() && lines[end].indexOf('|') !== -1) {
                    table += renderRow(this.splitMarkdownTableRow(lines[end]), 'td');
                    end++;
                }
                table += '</tbody></table></div>';
                lines.splice(i, end - i, '@@AI_ASSISTANT_TABLE_' + tables.length + '@@');
                tables.push(table);
            }
            content = this.escapeHtml(lines.join('\n'));

            // Inline markdown.
            content = content.replace(/`([^`]+)`/g, '<code>$1</code>');
            content = content.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
            content = content.replace(/\*([^*]+)\*/g, '<em>$1</em>');
            content = content.replace(/\[([^\]]+)\]\(([^)]+)\)/g, function(match, label, href) {
                var decodedHref = self.decodeHtmlEntities(href);
                var escapedHref = self.escapeAttribute
                    ? self.escapeAttribute(decodedHref)
                    : self.escapeHtml(decodedHref).replace(/"/g, '&quot;').replace(/'/g, '&#039;');
                return '<a href="' + escapedHref + '"' + self.getExternalLinkAttributes(decodedHref) + '>' + label + '</a>';
            });
            content = this.linkifyPlainUrls(content);

            // Block markdown.
            content = content.replace(/^### (.+)$/gm, '<h4>$1</h4>');
            content = content.replace(/^## (.+)$/gm, '<h3>$1</h3>');
            content = content.replace(/^# (.+)$/gm, '<h2>$1</h2>');

            content = this.renderMarkdownBlocks(content);
            content = content.replace(/@@AI_ASSISTANT_TABLE_(\d+)@@/g, function(match, index) {
                return tables[Number(index)] || '';
            });
            content = content.replace(/@@AI_ASSISTANT_CODE_BLOCK_(\d+)@@/g, function(match, index) {
                return codeBlocks[Number(index)] || '';
            });

            return content;
        },

        splitMarkdownTableRow: function(line) {
            var cells = [];
            var cell = '';
            var text = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
            for (var i = 0; i < text.length; i++) {
                if (text[i] === '\\' && text[i + 1] === '|') {
                    cell += '|';
                    i++;
                } else if (text[i] === '|') {
                    cells.push(cell.trim());
                    cell = '';
                } else {
                    cell += text[i];
                }
            }
            cells.push(cell.trim());
            return cells;
        },

        getExternalLinkAttributes: function(href) {
            var config = typeof aiAssistantConfig !== 'undefined' ? aiAssistantConfig : {};
            var currentUrl = window.location && window.location.href || config.homeUrl;
            if (!currentUrl) return '';

            try {
                var url = new URL(href, currentUrl);
                if (/^https?:$/.test(url.protocol) && url.origin !== new URL(currentUrl).origin) {
                    return ' target="_blank" rel="noopener noreferrer"';
                }
            } catch (e) {
                // Incomplete links can occur while streaming a response.
            }
            return '';
        },

        linkifyPlainUrls: function(content) {
            var self = this;
            var protectedDepth = 0;

            // Only link text, never existing links, code, or HTML attributes.
            return content.split(/(<[^>]+>)/g).map(function(part) {
                if (part.charAt(0) === '<') {
                    if (/^<(a|code)\b/i.test(part)) protectedDepth++;
                    if (/^<\/(a|code)>/i.test(part)) protectedDepth--;
                    return part;
                }
                if (protectedDepth) return part;

                return part.replace(/\bhttps?:\/\/(?:(?!&(?:quot|lt|gt|#039);)[^\s<>"'])+/gi, function(url) {
                    var suffix = '';
                    while (/[.,!?;:]$/.test(url) ||
                        (/\)$/.test(url) && (url.match(/\)/g) || []).length > (url.match(/\(/g) || []).length) ||
                        (/\]$/.test(url) && (url.match(/\]/g) || []).length > (url.match(/\[/g) || []).length)) {
                        suffix = url.slice(-1) + suffix;
                        url = url.slice(0, -1);
                    }
                    return '<a href="' + url + '"' + self.getExternalLinkAttributes(self.decodeHtmlEntities(url)) + '>' + url + '</a>' + suffix;
                });
            }).join('');
        },

        decodeHtmlEntities: function(value) {
            var decoded = String(value == null ? '' : value);

            for (var i = 0; i < 3; i++) {
                var next = decoded.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g, function(match, entity) {
                    var lower = entity.toLowerCase();
                    var named = {
                        amp: '&',
                        lt: '<',
                        gt: '>',
                        quot: '"',
                        apos: "'",
                        nbsp: ' '
                    };

                    if (Object.prototype.hasOwnProperty.call(named, lower)) {
                        return named[lower];
                    }

                    if (lower.charAt(0) === '#') {
                        var isHex = lower.charAt(1) === 'x';
                        var code = parseInt(lower.slice(isHex ? 2 : 1), isHex ? 16 : 10);
                        if (!isNaN(code)) {
                            return String.fromCharCode(code);
                        }
                    }

                    return match;
                });

                if (next === decoded) {
                    break;
                }
                decoded = next;
            }

            return decoded;
        },

        renderMarkdownBlocks: function(content) {
            var html = [];
            var blocks = content.split(/\n{2,}/);

            blocks.forEach(function(block) {
                var lines = block.trim().split('\n');
                var paragraphLines = [];

                function flushParagraph() {
                    if (!paragraphLines.length) return;
                    html.push('<p>' + paragraphLines.join('<br>') + '</p>');
                    paragraphLines = [];
                }

                lines.forEach(function(line) {
                    if (!line.trim()) {
                        flushParagraph();
                        return;
                    }

                    if (/^<h[234]>.*<\/h[234]>$/.test(line) || /^@@AI_ASSISTANT_(?:CODE_BLOCK|TABLE)_\d+@@$/.test(line)) {
                        flushParagraph();
                        html.push(line);
                        return;
                    }

                    paragraphLines.push(line);
                });

                flushParagraph();
            });

            return html.join('');
        },

        getWelcomeTips: function() {
            var config = typeof aiAssistantConfig !== 'undefined' ? aiAssistantConfig : {};
            var tips = config.welcomeTips || [];

            if (typeof tips === 'string') {
                tips = [tips];
            }
            if (!Array.isArray(tips)) {
                return [];
            }

            return tips.map(function(tip) {
                return typeof tip === 'string' ? tip.trim() : '';
            }).filter(function(tip) {
                return tip !== '';
            });
        },

        normalizeWelcomeTipForMessage: function(tip) {
            return String(tip || '').trim().replace(/^tip:\s*/i, '');
        },

        isMyWordPressSite: function() {
            var config = typeof aiAssistantConfig !== 'undefined' ? aiAssistantConfig : {};
            var urls = [
                config.homeUrl || '',
                config.adminUrl || '',
                config.restApiUrl || ''
            ];

            if (typeof window !== 'undefined' && window.location && window.location.href) {
                urls.push(window.location.href);
            }

            return urls.some(function(url) {
                if (!url) {
                    return false;
                }

                try {
                    return new URL(url, window.location && window.location.href ? window.location.href : undefined).hostname === 'my.wordpress.net';
                } catch (e) {
                    return false;
                }
            });
        },

        getWelcomeIntro: function() {
            if (this.isMyWordPressSite()) {
                return __('Hello! I\'m your AI Assistant. I can help you shape My WordPress into your personal software home: create private apps, organize data and memories, manage plugins, and adapt workflows. What would you like to do?', 'ai-assistant');
            }

            return __('Hello! I\'m your AI Assistant. I can help you manage your WordPress installation - read and modify files, manage plugins, query the database, and more. What would you like to do?', 'ai-assistant');
        },

        buildWelcomeMessage: function() {
            var message = this.getWelcomeIntro();
            var tips = this.getWelcomeTips();
            if (!tips.length) {
                return message;
            }

            tips = tips.map(this.normalizeWelcomeTipForMessage).filter(function(tip) {
                return tip !== '';
            });
            if (!tips.length) {
                return message;
            }

            return message + '\n\n' + __('A few tips for this area of your WordPress:', 'ai-assistant') + '\n- ' + tips.join('\n- ');
        },

        getModelInfoOptions: function(provider, model) {
            var options = this.getModelOptions ? this.getModelOptions(provider, model) : [];
            if ((!options || options.length === 0) && model) {
                options = [{ id: model, name: model }];
            }
            return options || [];
        },

        getModelInfoDisplayName: function(provider, model, options) {
            model = String(model || '').trim();
            options = options || [];

            for (var i = 0; i < options.length; i++) {
                var id = String(options[i].id || '').trim();
                if (id === model && options[i].name) {
                    return String(options[i].name);
                }
            }

            return this.getModelDisplayName ? this.getModelDisplayName(provider, model) : model;
        },

        renderModelInfoControl: function($line, provider, model) {
            model = String(model || '').trim();
            if (!model) return;

            var options = this.getModelInfoOptions(provider, model);
            var selectionLocked = this.conversationReadOnly || (this.isModelSelectionLocked && this.isModelSelectionLocked());
            $line.append(' (');

            if (options.length > 1 && this.selectModelForCurrentChat && !selectionLocked) {
                var $select = $('<select class="ai-model-select" aria-label="Model"></select>')
                    .attr('data-provider', provider)
                    .attr('data-current-model', model)
                    .attr('title', __('Change model', 'ai-assistant'))
                    .prop('disabled', !!this.isLoading);

                options.forEach(function(option) {
                    var id = String(option.id || '').trim();
                    if (!id) return;
                    var name = String(option.name || id);

                    $('<option>')
                        .val(id)
                        .text(name)
                        .attr('title', id)
                        .prop('selected', id === model)
                        .appendTo($select);
                });

                var $wrap = $('<span class="ai-model-select-wrap"></span>')
                    .append($('<span class="ai-model-select-sizer" aria-hidden="true"></span>'))
                    .append($select);
                $line.append($wrap);
                this.syncModelSelectWidth($select);
            } else {
                $line.append(
                    $('<span class="ai-model-label"></span>')
                        .text(this.getModelInfoDisplayName(provider, model, options))
                        .attr('title', model)
                );
            }

            $line.append(')');
        },

        syncModelSelectWidth: function($select) {
            if (!$select || !$select.length) return;

            var selectedText = $select.find('option:selected').text() || $select.val() || '';
            var $sizer = $select.closest('.ai-model-select-wrap').find('.ai-model-select-sizer');
            if (!$sizer.length) return;

            $sizer.text(selectedText);
            var measuredWidth = Math.ceil($sizer.outerWidth());
            $select.css('--ai-model-select-width', measuredWidth > 0 ? measuredWidth + 11 + 'px' : 'auto');
        },

        syncModelSelectWidths: function() {
            var self = this;
            $('.ai-model-select').each(function() {
                self.syncModelSelectWidth($(this));
            });
        },

        addModelInfoMessage: function(provider, model) {
            var providerName = this.getProviderName(provider);
            if (this.conversationReadOnly) {
                this.addMessage('system', sprintf(__('Saved conversation with %s', 'ai-assistant'), providerName), 'ai-model-info');
                return;
            }
            this.addMessage('system', sprintf(__('You\'re chatting with **%s**', 'ai-assistant'), providerName), 'ai-model-info');

            var $message = $('#ai-assistant-messages .ai-model-info').last();
            var $line = $message.find('.ai-message-content p').first();
            if (!$line.length) {
                $line = $message.find('.ai-message-content');
            }

            $line.addClass('ai-model-info-line');
            // translators: %s: AI provider name.
            $line.html(sprintf(__('You\'re chatting with <strong>%s</strong>', 'ai-assistant'), this.escapeHtml(providerName)));
            this.renderModelInfoControl($line, provider, model);
        },

        handleModelSelectionChange: function($select) {
            var provider = String($select.attr('data-provider') || '').trim();
            var model = String($select.val() || '').trim();
            var previousModel = String($select.attr('data-current-model') || '').trim();

            if (!provider || !model || !this.selectModelForCurrentChat(provider, model)) {
                if (previousModel) {
                    $select.val(previousModel);
                }
                return;
            }

            $select.attr('data-current-model', model);
            this.syncModelSelectWidth($select);
            $('#ai-assistant-messages .ai-model-warning, #ai-assistant-messages .ai-model-note').remove();
            this.showModelUpgradeNotice(provider, model);

            if (this.updateSendButton) {
                this.updateSendButton();
            }
            if (this.updateTokenCount) {
                this.updateTokenCount();
            }

            if (this.getMessagesForSave && this.getMessagesForSave().length > 0) {
                this.conversationDirty = true;
                if (this.autoSaveConversation) {
                    this.autoSaveConversation();
                }
            }
        },

        loadWelcomeMessage: function() {
            if (this.conversationReadOnly) return;
            if (this.hasUncheckedBrowserProviderStatuses && this.hasUncheckedBrowserProviderStatuses()) {
                var self = this;
                var wasPendingNewChat = this.pendingNewChat;
                this.addMessage('system', __('Checking local AI providers from this browser...', 'ai-assistant'), 'ai-welcome-message');
                this.ensureBrowserProviderStatuses().then(function() {
                    if (wasPendingNewChat && !self.pendingNewChat) {
                        return;
                    }
                    $('#ai-assistant-messages .ai-welcome-message, #ai-assistant-messages .ai-model-info, #ai-assistant-messages .ai-model-warning, #ai-assistant-messages .ai-model-note').remove();
                    if (self.pendingNewChat) {
                        self.pendingNewChatProvider = self.getProvider();
                        self.pendingNewChatModel = self.getModel();
                    } else {
                        self.conversationProvider = self.getProvider();
                        self.conversationModel = self.getModel();
                    }
                    self.updateSendButton();
                    self.loadWelcomeMessage();
                });
                return;
            }

            if (!this.isProviderConfigured()) {
                var hasConnectors = typeof aiAssistantProviders !== 'undefined' && aiAssistantProviders.source === 'connectors';
                var setupUrl = hasConnectors
                    ? (aiAssistantProviders.connectorsUrl || aiAssistantConfig.settingsUrl)
                    : aiAssistantConfig.settingsUrl;
                var setupLabel = hasConnectors ? __('Connectors', 'ai-assistant') : __('Settings', 'ai-assistant');
                var message = sprintf(__('Welcome! Connect an AI provider in [%1$s](%2$s) to start chatting. Use an API key ([your AI subscription may include API credits](#ai-provider-setup-help)) or a [local AI](#ai-local-setup-help).', 'ai-assistant'), setupLabel, setupUrl);
                if (hasConnectors && aiAssistantProviders.hasLocal) {
                    message += __(' Start your local server, then choose a model in AI Assistant settings.', 'ai-assistant');
                }
                if (!aiAssistantConfig.isPlayground) {
                    message += __('\n\nOr use [MCP Connect](https://github.com/akirk/mcp-connect) to work with your site from an external AI client.', 'ai-assistant');
                }
                this.addMessage('system', message, 'ai-welcome-message');
                var help = sprintf(__('1. Claim API credits from an eligible subscription by linking an API organization, or add paid API credit. See [OpenAI eligibility and activation](https://developers.openai.com/api/docs/guides/chatgpt-api-credits) or [Claude eligibility and activation](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers).\n2. Create an API key in that organization on the [OpenAI API platform](https://platform.openai.com/api-keys) or [Claude Console](https://platform.claude.com/settings/keys).\n3. Add the key for the matching provider in [%1$s](%2$s), then choose a model in AI Assistant.\n\nRequests use your provider’s API balance.', 'ai-assistant'), setupLabel, setupUrl);
                var localHelp = __('**A privacy-friendly, free alternative.** Run AI on your own device without sending your prompts to a cloud AI provider.\n\n1. Install [Ollama](https://ollama.com/) or [LM Studio](https://lmstudio.ai/) on this device, download a model, and start the local server. Allow requests from this website in the server’s browser access / CORS settings.', 'ai-assistant');
                if (hasConnectors) {
                    localHelp += sprintf(__('\n2. Open [AI Assistant settings](%s) and click **Scan again** next to **Save Changes**. LM Studio (localhost:1234) and Ollama (localhost:11434) are detected directly from this browser; no WordPress provider plugin is required.', 'ai-assistant'), aiAssistantConfig.settingsUrl);
                    localHelp += __('\n3. Choose a model in its provider card. For an unloaded LM Studio model, click **Load model**; this unloads other LLMs on that server. Drag the cards to set your preferred provider order.', 'ai-assistant');
                } else {
                    localHelp += sprintf(__('\n2. Choose Local in [Settings](%s), enter the local server endpoint, and choose a model.', 'ai-assistant'), setupUrl);
                }
                localHelp += __('\n\nNo API key is needed for local AI. The server must be reachable from this browser.', 'ai-assistant');
                var $welcome = $('#ai-assistant-messages .ai-welcome-message').last();
                $welcome.find('a[href="#ai-provider-setup-help"]').attr('aria-expanded', 'false').attr('aria-controls', 'ai-provider-setup-help');
                $welcome.find('.ai-message-content').append(
                    $('<div id="ai-provider-setup-help" hidden></div>').html(this.formatContent(help))
                );
                $welcome.find('a[href="#ai-local-setup-help"]').attr('aria-expanded', 'false').attr('aria-controls', 'ai-local-setup-help');
                $welcome.find('.ai-message-content').append(
                    $('<div id="ai-local-setup-help" hidden></div>').html(this.formatContent(localHelp))
                );
            } else {
                var provider = this.pendingNewChat
                    ? (this.pendingNewChatProvider || this.getProvider())
                    : this.getProvider();
                var model = this.pendingNewChat
                    ? (this.pendingNewChatModel || this.getModel())
                    : this.getModel();
                this.addMessage('assistant', this.buildWelcomeMessage(), 'ai-welcome-message');
                this.addModelInfoMessage(provider, model);
                this.showModelUpgradeNotice(provider, model);
                this.showLegacyKeyMigrationNotice();
            }

            if (this.positionPreviousConversationAvailableSuggestion) {
                this.positionPreviousConversationAvailableSuggestion();
            }
        },

        showModelUpgradeNotice: function(provider, model) {
            if (!this.getModelUpgradeInfo) return;

            var upgrade = this.getModelUpgradeInfo(provider, model);
            if (!upgrade) return;

            var replacement = upgrade.replacement || '';
            var replacementText = replacement;
            if (upgrade.replacementName && upgrade.replacementName !== replacement) {
                replacementText = '**' + upgrade.replacementName + '** (`' + replacement + '`)';
            } else if (replacement) {
                replacementText = '`' + replacement + '`';
            }

            var severity = upgrade.severity || 'warning';
            var isWarning = severity === 'warning';
            var message;

            if (isWarning) {
                var statusText = upgrade.status === 'retired' ? 'retired' :
                                 upgrade.status === 'deprecated' ? 'deprecated' :
                                 upgrade.status === 'outdated' ? 'several versions behind' : 'outdated';
                message = 'Model warning: `' + model + '` is ' + statusText + '.';
            } else {
                message = 'Model note: A newer model is available.';
            }

            if (replacementText) {
                message += isWarning
                    ? ' Use ' + replacementText + ' for newer results.'
                    : ' Newer option: ' + replacementText + '.';
            }
            if (upgrade.retirement) {
                message += ' Retirement: ' + upgrade.retirement + '.';
            }
            if (typeof aiAssistantConfig !== 'undefined' && aiAssistantConfig.settingsUrl) {
                message += isWarning
                    ? ' Change it in [Settings](' + aiAssistantConfig.settingsUrl + ').'
                    : ' Review options in [Settings](' + aiAssistantConfig.settingsUrl + ').';
            }

            this.addMessage('system', message, isWarning ? 'ai-model-warning' : 'ai-model-note');
        },

        /**
         * Show a one-time notice when Connectors is available but the user
         * still has legacy API keys in localStorage from before the upgrade.
         */
        showLegacyKeyMigrationNotice: function() {
            var hasConnectors = typeof aiAssistantProviders !== 'undefined' && aiAssistantProviders.source === 'connectors';
            if (!hasConnectors) return;

            // Already dismissed?
            if (this.getSetting('legacyKeyNoticeDismissed')) return;

            // Check for legacy localStorage API keys
            var hasLegacyKeys = !!(this.getSetting('anthropicApiKey') || this.getSetting('openaiApiKey'));
            if (!hasLegacyKeys) return;

            var connectorsUrl = aiAssistantProviders.connectorsUrl || aiAssistantConfig.settingsUrl;
            this.addMessage('system',
                'Your API keys are stored in this browser from a previous setup. ' +
                'Your site now supports [WordPress Connectors](' + connectorsUrl + ') — ' +
                'you can manage providers there instead, and they\'ll work across all your devices. ' +
                'Once configured, you can clear your browser keys in [Settings](' + aiAssistantConfig.settingsUrl + ').',
                'ai-migration-notice'
            );

            // Don't show again
            this.setSetting('legacyKeyNoticeDismissed', '1');
        },

        loadConversationWelcome: function(provider, model) {
            if (this.conversationReadOnly) {
                if (provider) this.addModelInfoMessage(provider, model);
                return;
            }
            this.addMessage('assistant', this.buildWelcomeMessage(), 'ai-welcome-message');
            // Only show model info if the conversation has it saved
            if (provider) {
                this.addModelInfoMessage(provider, model);
                this.showModelUpgradeNotice(provider, model);
            }
        },

        getProviderName: function(provider) {
            if (
                typeof aiAssistantProviders !== 'undefined' &&
                aiAssistantProviders.available &&
                aiAssistantProviders.available[provider] &&
                aiAssistantProviders.available[provider].name
            ) {
                return aiAssistantProviders.available[provider].name;
            }

            return provider === 'anthropic' ? 'Anthropic' :
                   provider === 'openai' ? 'OpenAI' :
                   provider === 'local' ? __('Local LLM', 'ai-assistant') : provider;
        },

        rebuildMessagesUI: function() {
            var self = this;

            // First pass: collect resolved tool IDs and their results
            var resolvedToolIds = {};
            var toolResults = {}; // tool_use_id -> parsed result object
            this.messages.forEach(function(msg) {
                if (msg.role === 'user' && Array.isArray(msg.content)) {
                    msg.content.forEach(function(block) {
                        if (block.type === 'tool_result' && block.tool_use_id) {
                            resolvedToolIds[block.tool_use_id] = true;
                            var raw = Array.isArray(block.content)
                                ? (block.content[0] && block.content[0].text || '')
                                : (block.content || '');
                            try { toolResults[block.tool_use_id] = JSON.parse(raw); } catch(e) { toolResults[block.tool_use_id] = raw; }
                        }
                    });
                }
                if (msg.role === 'tool' && msg.tool_call_id) {
                    resolvedToolIds[msg.tool_call_id] = true;
                    try { toolResults[msg.tool_call_id] = JSON.parse(msg.content); } catch(e) { toolResults[msg.tool_call_id] = msg.content; }
                }
            });

            // Collect pending tool calls to process at the end
            var pendingToolCalls = [];
            // Accumulate resolved tool uses across consecutive tool-only turns
            var accumulatedToolUses = [];

            var flushToolUseGroup = function() {
                if (accumulatedToolUses.length > 0) {
                    self.addToolUseGroup(accumulatedToolUses);
                    accumulatedToolUses = [];
                }
            };

            // Second pass: render messages
            this.messages.forEach(function(msg) {
                if (msg && msg._hidden) {
                    if (msg._contextReference && self.showConversationContinuationReference) {
                        flushToolUseGroup();
                        self.showConversationContinuationReference({
                            id: msg._contextReference.conversation_id || msg._contextReference.id,
                            title: msg._contextReference.title || '',
                            url: msg._contextReference.url || ''
                        }, msg.content);
                    }
                    return;
                }

                if (msg.role === 'user') {
                    // Real user text flushes accumulated tool uses first
                    var hasText = typeof msg.content === 'string'
                        ? msg.content.trim()
                        : Array.isArray(msg.content) && msg.content.some(function(b) { return b.type === 'text' && b.text && b.text.trim(); });
                    if (hasText) {
                        flushToolUseGroup();
                    }
                    if (typeof msg.content === 'string' && msg.content.trim()) {
                        self.addMessage('user', msg.content, null, { timestamp: msg._ts });
                    } else if (Array.isArray(msg.content)) {
                        msg.content.forEach(function(block) {
                            if (block.type === 'text' && block.text && block.text.trim()) {
                                self.addMessage('user', block.text, null, { timestamp: msg._ts });
                            }
                            // tool_result blocks are skipped - shown with tool_use
                        });
                    }
                } else if (msg.role === 'assistant') {
                    if (msg._thinking && String(msg._thinking).trim()) {
                        flushToolUseGroup();
                        self.addThinkingMessage(msg._thinking, msg._thinkingDurationMs || 0);
                    }
                    if (typeof msg.content === 'string' && msg.content.trim()) {
                        flushToolUseGroup();
                        self.addMessage('assistant', msg.content, null, { timestamp: msg._ts });
                    }
                    if (Array.isArray(msg.content)) {
                        var hasAssistantText = msg.content.some(function(b) { return b.type === 'text' && b.text && b.text.trim(); });
                        if (hasAssistantText) flushToolUseGroup();
                        msg.content.forEach(function(block) {
                            if (block.type === 'text' && block.text && block.text.trim()) {
                                self.addMessage('assistant', block.text, null, { timestamp: msg._ts });
                            } else if (block.type === 'tool_use') {
                                if (resolvedToolIds[block.id]) {
                                    accumulatedToolUses.push({ name: block.name, input: block.input || block.arguments || {}, result: toolResults[block.id] });
                                } else {
                                    pendingToolCalls.push({
                                        id: block.id,
                                        name: block.name,
                                        arguments: block.input || block.arguments || {}
                                    });
                                }
                            }
                        });
                    }
                    // OpenAI format
                    if (msg.tool_calls && Array.isArray(msg.tool_calls)) {
                        msg.tool_calls.forEach(function(tc) {
                            var args = tc.function ? tc.function.arguments : tc.arguments;
                            var name = tc.function ? tc.function.name : tc.name;
                            try {
                                if (typeof args === 'string') args = JSON.parse(args);
                            } catch(e) { args = {}; }
                            if (resolvedToolIds[tc.id]) {
                                accumulatedToolUses.push({ name: name, input: args || {}, result: toolResults[tc.id] });
                            } else {
                                pendingToolCalls.push({ id: tc.id, name: name, arguments: args || {} });
                            }
                        });
                    }
                } else if (msg.role === 'tool') {
                    // Skip - shown with tool_use
                }
                if (Array.isArray(msg._providerErrors)) {
                    flushToolUseGroup();
                    msg._providerErrors.forEach(function(error) {
                        self.addMessage('error', error.content, 'ai-provider-error', {
                            timestamp: error.timestamp,
                            retryable: !self.conversationReadOnly
                        });
                    });
                }
            });
            flushToolUseGroup();

            // Process pending tool calls through normal flow
            if (!this.conversationReadOnly && pendingToolCalls.length > 0) {
                var provider = this.conversationProvider || this.getProvider();
                this.streamComplete = true;
                this.executingToolCount = 0;
                this.pendingToolResults = [];
                this.pendingToolChecks = 0;
                this.processToolCalls(pendingToolCalls, provider === 'anthropic' ? 'anthropic' : 'openai');
            }

            // Show container and scroll to bottom
            var $messages = $('#ai-assistant-messages');
            $messages.css('visibility', 'visible');
            if (this.showCurrentAiChangesSuggestion) {
                this.showCurrentAiChangesSuggestion();
            }
            this.scrollToBottom(true);
        },

        getTokenNumber: function(value) {
            var number = parseInt(value, 10);
            return Number.isFinite(number) && number > 0 ? number : 0;
        },

        cloneTokenUsagePayload: function(usage) {
            if (!usage || typeof usage !== 'object') {
                return null;
            }

            try {
                return JSON.parse(JSON.stringify(usage));
            } catch (e) {
                return null;
            }
        },

        estimateCharsForMessage: function(msg) {
            var totalChars = 0;

            if (!msg) {
                return totalChars;
            }

            if (typeof msg.content === 'string') {
                totalChars += msg.content.length;
            } else if (Array.isArray(msg.content)) {
                msg.content.forEach(function(block) {
                    if (!block) {
                        return;
                    }

                    if (block.type === 'text' && block.text) {
                        totalChars += block.text.length;
                    } else if (block.type === 'tool_use' && block.input) {
                        totalChars += JSON.stringify(block.input).length;
                    } else if (block.type === 'tool_result' && block.content) {
                        totalChars += String(block.content).length;
                    }
                });
            }

            if (msg.tool_calls) {
                totalChars += JSON.stringify(msg.tool_calls).length;
            }

            return totalChars;
        },

        estimateTokensFromChars: function(chars) {
            return Math.ceil(Math.max(0, chars) / 4);
        },

        estimateTokensForMessages: function(messages, includeSystemPrompt) {
            var totalChars = includeSystemPrompt === false ? 0 : (this.systemPrompt || '').length;

            (messages || []).forEach(function(msg) {
                totalChars += this.estimateCharsForMessage(msg);
            }, this);

            return this.estimateTokensFromChars(totalChars);
        },

        estimateTokens: function() {
            return this.estimateTokensForMessages(this.messages, true);
        },

        normalizeTokenUsage: function(usage, provider, model, source) {
            usage = usage || {};
            source = source || 'provider';

            var cacheCreationInput = this.getTokenNumber(usage.cache_creation_input_tokens);
            var rawCacheReadInput = this.getTokenNumber(usage.cache_read_input_tokens);
            var cacheReadInput = rawCacheReadInput;
            var openAiCachedInput = 0;

            if (usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens) {
                openAiCachedInput += this.getTokenNumber(usage.prompt_tokens_details.cached_tokens);
            }
            if (usage.input_tokens_details && usage.input_tokens_details.cached_tokens) {
                openAiCachedInput += this.getTokenNumber(usage.input_tokens_details.cached_tokens);
            }
            openAiCachedInput += this.getTokenNumber(usage.input_cached_tokens);

            cacheReadInput += openAiCachedInput;

            var legacyCachedInput = this.getTokenNumber(usage.cached_input_tokens);
            if (!cacheCreationInput && !cacheReadInput && legacyCachedInput) {
                cacheReadInput = legacyCachedInput;
            }

            var cachedInput = cacheCreationInput + cacheReadInput;

            var inputTokens = this.getTokenNumber(usage.input_tokens);
            if (!inputTokens) {
                inputTokens = this.getTokenNumber(usage.prompt_tokens);
            }
            if (!inputTokens) {
                inputTokens = this.getTokenNumber(usage.prompt_eval_count);
            }

            var alreadyNormalized = this.getTokenNumber(usage.version) > 0 &&
                Object.prototype.hasOwnProperty.call(usage, 'cached_input_tokens');
            if (!alreadyNormalized) {
                inputTokens += cacheCreationInput + rawCacheReadInput;
            }

            var outputTokens = this.getTokenNumber(usage.output_tokens);
            if (!outputTokens) {
                outputTokens = this.getTokenNumber(usage.completion_tokens);
            }
            if (!outputTokens) {
                outputTokens = this.getTokenNumber(usage.eval_count);
            }

            var reasoningOutput = this.getTokenNumber(usage.reasoning_output_tokens);
            if (usage.completion_tokens_details && usage.completion_tokens_details.reasoning_tokens) {
                reasoningOutput += this.getTokenNumber(usage.completion_tokens_details.reasoning_tokens);
            }
            if (usage.output_tokens_details) {
                reasoningOutput += this.getTokenNumber(usage.output_tokens_details.reasoning_tokens);
                reasoningOutput += this.getTokenNumber(usage.output_tokens_details.thinking_tokens);
            }

            var totalTokens = this.getTokenNumber(usage.total_tokens);
            if (!totalTokens || (!alreadyNormalized && (cacheCreationInput || rawCacheReadInput) && totalTokens < inputTokens + outputTokens)) {
                totalTokens = inputTokens + outputTokens;
            }

            var normalized = {
                version: 1,
                source: source,
                provider: provider || '',
                model: model || '',
                input_tokens: inputTokens,
                output_tokens: outputTokens,
                total_tokens: totalTokens,
                cached_input_tokens: cachedInput,
                cache_creation_input_tokens: cacheCreationInput,
                cache_read_input_tokens: cacheReadInput,
                reasoning_output_tokens: reasoningOutput
            };

            if (source === 'provider') {
                var rawUsage = usage.raw_usage
                    ? this.cloneTokenUsagePayload(usage.raw_usage)
                    : this.cloneTokenUsagePayload(usage);

                if (rawUsage) {
                    normalized.raw_usage = rawUsage;
                }
            }

            return normalized;
        },

        mergeTokenUsage: function(current, next) {
            if (!next) {
                return current || null;
            }

            current = current ? $.extend({}, current) : {};
            Object.keys(next).forEach(function(key) {
                if (next[key] !== null && next[key] !== undefined) {
                    current[key] = next[key];
                }
            });

            return current;
        },

        createEstimatedTokenUsage: function(message, provider, model, requestMessages) {
            return this.normalizeTokenUsage({
                input_tokens: this.estimateTokensForMessages(requestMessages || this.messages, false),
                output_tokens: this.estimateTokensFromChars(this.estimateCharsForMessage(message))
            }, provider, model, 'estimate');
        },

        attachTokenUsageToAssistantMessage: function(message, provider, model, providerUsage, requestMessages) {
            if (!message || message.role !== 'assistant') {
                return message;
            }

            var usage = providerUsage
                ? this.normalizeTokenUsage(providerUsage, provider, model, 'provider')
                : this.createEstimatedTokenUsage(message, provider, model, requestMessages);

            if (usage.input_tokens > 0 || usage.output_tokens > 0) {
                message._usage = usage;
            }

            return message;
        },

        getMessageSubagentTokenUsage: function(message) {
            if (!message || !message._subagent_usage) {
                return null;
            }

            return this.normalizeTokenUsage(
                message._subagent_usage,
                message._subagent_usage.provider || '',
                message._subagent_usage.model || '',
                message._subagent_usage.source || 'provider'
            );
        },

        getMessageTokenUsage: function(message, priorMessages) {
            if (message && message._usage) {
                return this.normalizeTokenUsage(
                    message._usage,
                    message._usage.provider || '',
                    message._usage.model || '',
                    message._usage.source || 'provider'
                );
            }

            if (message && message.role === 'assistant') {
                return this.createEstimatedTokenUsage(message, '', '', [
                    { role: 'system', content: this.systemPrompt || '' }
                ].concat(priorMessages || []));
            }

            return null;
        },

        getTokenUsageSummary: function() {
            var summary = {
                version: 1,
                input_tokens: 0,
                output_tokens: 0,
                total_tokens: 0,
                cached_input_tokens: 0,
                cache_creation_input_tokens: 0,
                cache_read_input_tokens: 0,
                reasoning_output_tokens: 0,
                subagent_input_tokens: 0,
                subagent_output_tokens: 0,
                subagent_total_tokens: 0,
                subagent_cached_input_tokens: 0,
                subagent_reasoning_output_tokens: 0,
                subagent_saved_tokens: 0,
                subagent_source: 'none',
                source: 'none'
            };
            var priorMessages = [];
            var hasProvider = false;
            var hasEstimate = false;
            var subagentHasProvider = false;
            var subagentHasEstimate = false;
            var hiddenSubagentContextTokens = 0;

            function applySource(usage) {
                if (!usage) {
                    return;
                }
                if (usage.source === 'provider') {
                    hasProvider = true;
                } else if (usage.source && usage.source !== 'none') {
                    hasEstimate = true;
                }
            }

            (this.messages || []).forEach(function(message) {
                var usage = this.getMessageTokenUsage(message, priorMessages);
                if (usage) {
                    if (hiddenSubagentContextTokens > 0) {
                        summary.subagent_saved_tokens += hiddenSubagentContextTokens;
                    }
                    summary.input_tokens += usage.input_tokens;
                    summary.output_tokens += usage.output_tokens;
                    summary.total_tokens += usage.total_tokens || usage.input_tokens + usage.output_tokens;
                    summary.cached_input_tokens += usage.cached_input_tokens || 0;
                    summary.cache_creation_input_tokens += usage.cache_creation_input_tokens || 0;
                    summary.cache_read_input_tokens += usage.cache_read_input_tokens || 0;
                    summary.reasoning_output_tokens += usage.reasoning_output_tokens || 0;
                    applySource(usage);
                }

                var subagentUsage = this.getMessageSubagentTokenUsage(message);
                if (subagentUsage) {
                    var subagentTotal = subagentUsage.total_tokens || subagentUsage.input_tokens + subagentUsage.output_tokens;
                    summary.input_tokens += subagentUsage.input_tokens;
                    summary.output_tokens += subagentUsage.output_tokens;
                    summary.total_tokens += subagentTotal;
                    summary.cached_input_tokens += subagentUsage.cached_input_tokens || 0;
                    summary.reasoning_output_tokens += subagentUsage.reasoning_output_tokens || 0;
                    summary.subagent_input_tokens += subagentUsage.input_tokens;
                    summary.subagent_output_tokens += subagentUsage.output_tokens;
                    summary.subagent_total_tokens += subagentTotal;
                    summary.subagent_cached_input_tokens += subagentUsage.cached_input_tokens || 0;
                    summary.subagent_reasoning_output_tokens += subagentUsage.reasoning_output_tokens || 0;
                    hiddenSubagentContextTokens += subagentTotal;
                    applySource(subagentUsage);
                    if (subagentUsage.source === 'provider') {
                        subagentHasProvider = true;
                    } else if (subagentUsage.source && subagentUsage.source !== 'none') {
                        subagentHasEstimate = true;
                    }
                }
                priorMessages.push(message);
            }, this);

            summary.source = hasProvider && hasEstimate ? 'mixed' : (hasProvider ? 'provider' : (hasEstimate ? 'estimate' : 'none'));
            summary.subagent_source = subagentHasProvider && subagentHasEstimate ? 'mixed' : (subagentHasProvider ? 'provider' : (subagentHasEstimate ? 'estimate' : 'none'));

            return summary;
        },

        formatTokenNumber: function(tokens) {
            tokens = this.getTokenNumber(tokens);
            if (tokens >= 1000000) {
                return (tokens / 1000000).toFixed(tokens >= 10000000 ? 0 : 1).replace(/\.0$/, '') + 'm';
            }
            if (tokens >= 1000) {
                return (tokens / 1000).toFixed(tokens >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k';
            }
            return tokens.toLocaleString();
        },

        formatTokenDetail: function(tokens) {
            return this.getTokenNumber(tokens).toLocaleString();
        },

        formatTokenValue: function(tokens, estimated, compact) {
            return (compact ? this.formatTokenNumber(tokens) : this.formatTokenDetail(tokens)) + (estimated ? '*' : '');
        },

        updateTokenCount: function() {
            var usage = this.getTokenUsageSummary();
            var totalTokens = usage.total_tokens || usage.input_tokens + usage.output_tokens;
            var cacheReadTokens = usage.cache_read_input_tokens || 0;
            var freshTotal = Math.max(0, totalTokens - cacheReadTokens);
            var visibleTotal = cacheReadTokens > 0 ? freshTotal : totalTokens;
            var usageEstimated = usage.source !== 'provider';
            var visibleEstimated = visibleTotal > 0 && usageEstimated;
            var display = this.formatTokenValue(visibleTotal, visibleEstimated, true) + (cacheReadTokens > 0 ? ' fresh tokens' : ' tokens');
            var totalEstimated = totalTokens > 0 && usageEstimated;
            var inputEstimated = usage.input_tokens > 0 && usageEstimated;
            var outputEstimated = usage.output_tokens > 0 && usageEstimated;
            var freshEstimated = freshTotal > 0 && usageEstimated;
            var hasEstimatedValues = totalEstimated || freshEstimated || inputEstimated || outputEstimated;
            var subagentEstimated = usage.subagent_total_tokens > 0 && usage.subagent_source !== 'provider';
            var savedEstimated = usage.subagent_saved_tokens > 0;
            hasEstimatedValues = hasEstimatedValues || subagentEstimated || savedEstimated;
            var freshTotalRow = cacheReadTokens > 0 ? (
                '<div class="ai-token-hover-row ai-token-explained-row">' +
                    '<span class="ai-token-context-label">Fresh sent and received' +
                        '<span class="ai-token-info" tabindex="0" aria-label="Fresh sent and received excludes input the provider reported as read from prompt cache.">i</span>' +
                    '</span>' +
                    '<strong>' + this.formatTokenValue(freshTotal, freshEstimated, false) + '</strong>' +
                '</div>' +
                '<div class="ai-token-help">Total usage excluding prompt-cache reads. Cache reads are still context, but this separates reused input from fresh input and output.</div>'
            ) : '';
            var cacheReadRow = usage.cache_read_input_tokens > 0 ? (
                '<div class="ai-token-hover-row ai-token-explained-row">' +
                    '<span class="ai-token-context-label">Read from cache' +
                        '<span class="ai-token-info" tabindex="0" aria-label="Read from cache is input the provider reported as retrieved from prompt cache.">i</span>' +
                    '</span>' +
                    '<strong>' + this.formatTokenValue(usage.cache_read_input_tokens, false, false) + '</strong>' +
                '</div>' +
                '<div class="ai-token-help">Input tokens reused from prompt cache. They are still context, but providers typically bill them at cached-input rates.</div>'
            ) : '';
            var cacheCreationRow = usage.cache_creation_input_tokens > 0 ? (
                '<div class="ai-token-hover-row ai-token-explained-row">' +
                    '<span class="ai-token-context-label">Written to cache' +
                        '<span class="ai-token-info" tabindex="0" aria-label="Written to cache is input the provider reported as stored in prompt cache for later reuse.">i</span>' +
                    '</span>' +
                    '<strong>' + this.formatTokenValue(usage.cache_creation_input_tokens, false, false) + '</strong>' +
                '</div>' +
                '<div class="ai-token-help">Input tokens stored in prompt cache. Some providers bill cache writes differently from normal input and cache reads.</div>'
            ) : '';
            var subagentRow = usage.subagent_total_tokens > 0 ? (
                '<div class="ai-token-hover-row ai-token-explained-row">' +
                    '<span class="ai-token-context-label">Of which subagents' +
                        '<span class="ai-token-info" tabindex="0" aria-label="Subagent tokens are hidden delegate model calls used to inspect code, recall conversations, or inspect pages. They are included in the total usage above.">i</span>' +
                    '</span>' +
                    '<strong>' + this.formatTokenValue(usage.subagent_total_tokens, subagentEstimated, false) + '</strong>' +
                '</div>' +
                '<div class="ai-token-help">Tokens used by delegate subagents. These are included in total sent and received tokens, even though their hidden working transcript is not kept in the main conversation.</div>'
            ) : '';
            var savedRow = usage.subagent_saved_tokens > 0 ? (
                '<div class="ai-token-hover-row ai-token-explained-row">' +
                    '<span class="ai-token-context-label">Saved through subagents' +
                        '<span class="ai-token-info" tabindex="0" aria-label="Estimated tokens not resent to the main model because hidden subagent work stayed outside the conversation context.">i</span>' +
                    '</span>' +
                    '<strong>' + this.formatTokenValue(usage.subagent_saved_tokens, savedEstimated, false) + '</strong>' +
                '</div>' +
                '<div class="ai-token-help">Estimate: hidden subagent transcript tokens multiplied by later main-model requests where that hidden transcript would otherwise have been context.</div>'
            ) : '';
            var subagentSection = (subagentRow || savedRow) ? (
                '<div class="ai-token-section-title">Subagents</div>' +
                subagentRow +
                savedRow
            ) : '';
            var estimatedLegend = hasEstimatedValues
                ? '<div class="ai-token-hover-legend">* Estimated</div>'
                : '';
            var tooltip = '' +
                '<span class="ai-token-count-main">' + display + '</span>' +
                '<div class="ai-token-hover" role="tooltip">' +
                    '<div class="ai-token-hover-title">AI token usage</div>' +
                    freshTotalRow +
                    '<div class="ai-token-hover-row"><span>' + (cacheReadTokens > 0 ? 'Total processed' : 'Total sent and received') + '</span><strong>' + this.formatTokenValue(totalTokens, totalEstimated, false) + '</strong></div>' +
                    '<div class="ai-token-hover-row ai-token-explained-row">' +
                        '<span class="ai-token-context-label">Sent to AI (input)' +
                            '<span class="ai-token-info" tabindex="0" aria-label="Input tokens are what this chat sent to the AI model: instructions, conversation context, user messages, tool results, and metadata.">i</span>' +
                        '</span>' +
                        '<strong>' + this.formatTokenValue(usage.input_tokens, inputEstimated, false) + '</strong>' +
                    '</div>' +
                    '<div class="ai-token-help">Cumulative tokens sent to the AI across requests. Each request resends the needed context, so this can be higher than the visible conversation.</div>' +
                    cacheReadRow +
                    cacheCreationRow +
                    '<div class="ai-token-hover-row ai-token-explained-row">' +
                        '<span class="ai-token-context-label">Received from AI (output)' +
                            '<span class="ai-token-info" tabindex="0" aria-label="Output tokens are what the AI model returned: assistant text, tool calls, and reported reasoning tokens when available.">i</span>' +
                        '</span>' +
                        '<strong>' + this.formatTokenValue(usage.output_tokens, outputEstimated, false) + '</strong>' +
                    '</div>' +
                    '<div class="ai-token-help">Cumulative tokens received from the AI, including assistant text, tool-call JSON, and reported reasoning tokens when available.</div>' +
                    subagentSection +
                    estimatedLegend +
                '</div>';

            var $counter = $('#ai-token-count');
            $counter.html(tooltip);
            $counter.removeAttr('title');
            $counter.attr('tabindex', '0');
            var ariaLabel = display + '. Sent to AI ' + this.formatTokenDetail(usage.input_tokens) + ', received from AI ' + this.formatTokenDetail(usage.output_tokens);
            if (cacheReadTokens > 0) {
                ariaLabel += ', read from cache ' + this.formatTokenDetail(cacheReadTokens);
            }
            ariaLabel += '.';
            if (usage.subagent_total_tokens > 0) {
                ariaLabel += ' Of which subagents used ' + this.formatTokenDetail(usage.subagent_total_tokens) + '.';
            }
            if (usage.subagent_saved_tokens > 0) {
                ariaLabel += ' Estimated tokens saved through subagents ' + this.formatTokenDetail(usage.subagent_saved_tokens) + '.';
            }
            $counter.attr('aria-label', ariaLabel);
            $counter.removeClass('ai-tokens-warning ai-tokens-danger');

            if (visibleTotal > 100000) {
                $counter.addClass('ai-tokens-danger');
            } else if (visibleTotal > 50000) {
                $counter.addClass('ai-tokens-warning');
            }
        },

        toolCardsState: {},
        activeToolCardsGroupId: '',
        toolCardsGroupCounter: 0,

        formatBytes: function(bytes) {
            if (bytes < 1024) return bytes + ' B';
            if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
            return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
        },

        getTextByteLength: function(text) {
            text = String(text || '');
            if (typeof TextEncoder !== 'undefined') {
                return new TextEncoder().encode(text).length;
            }
            try {
                return unescape(encodeURIComponent(text)).length;
            } catch (e) {
                return text.length;
            }
        },

        getToolResultSummaryLabel: function(lineCount, text, returnedTruncated) {
            var summaryParts = [
                lineCount + ' line' + (lineCount !== 1 ? 's' : ''),
                this.formatBytes(this.getTextByteLength(text))
            ];
            if (returnedTruncated) {
                summaryParts.push('returned truncated to LLM');
            }
            return summaryParts.join(', ');
        },

        getCodeLanguageClass: function(language) {
            language = String(language || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
            return language ? 'ai-language-' + language : '';
        },

        setCodeLanguageClass: function(element, language) {
            var languageClass = this.getCodeLanguageClass(language);
            Array.prototype.slice.call(element.classList || []).forEach(function(className) {
                if (className.indexOf('ai-language-') === 0) {
                    element.classList.remove(className);
                }
            });
            if (languageClass) {
                element.classList.add(languageClass);
            }
        },

        markJsonPropertyTokens: function(element) {
            if (!element || typeof element.querySelectorAll !== 'function') {
                return;
            }

            Array.prototype.slice.call(element.querySelectorAll('.cm-string')).forEach(function(token) {
                var sibling = token.nextSibling;
                while (sibling) {
                    var text = sibling.textContent || '';
                    if (sibling.nodeType === 3) {
                        if (/^\s*:/.test(text)) {
                            token.classList.add('ai-json-key');
                            token.classList.add('cm-property');
                        }
                        if (text.trim() !== '') {
                            return;
                        }
                    } else if (sibling.nodeType === 1 && text.trim() !== '') {
                        return;
                    }
                    sibling = sibling.nextSibling;
                }
            });
        },

        highlightCode: function(element, code, language, isEdit, options) {
            options = options || {};
            var effectiveLanguage = language;
            if ((language === 'javascript' || language === 'js') && this.isJsonLikeText && this.isJsonLikeText(code)) {
                effectiveLanguage = 'json';
            }

            // Clear existing content
            element.textContent = '';
            this.setCodeLanguageClass(element, effectiveLanguage);

            if (isEdit) {
                // For diffs, render with line-by-line coloring using DOM methods
                var lines = code.split('\n');
                for (var i = 0; i < lines.length; i++) {
                    var line = lines[i];
                    var span = document.createElement('span');
                    span.className = 'ai-diff-line';
                    span.textContent = line;

                    if (line.startsWith('+ ')) {
                        span.classList.add('ai-diff-add');
                    } else if (line.startsWith('- ')) {
                        span.classList.add('ai-diff-remove');
                    } else if (line.startsWith('---')) {
                        span.classList.add('ai-diff-header');
                    } else if (line.startsWith('  ')) {
                        span.classList.add('ai-diff-context');
                    }

                    element.appendChild(span);
                }
                return;
            }

            // Try CodeMirror syntax highlighting
            if (effectiveLanguage && typeof wp !== 'undefined' && wp.CodeMirror && wp.CodeMirror.runMode) {
                var CM = wp.CodeMirror;
                // Only map languages that differ from their CodeMirror mode name
                var modeMap = {
                    'js': 'javascript',
                    'html': 'htmlmixed',
                    'json': {name: 'javascript', json: true}
                };
                var modeName = modeMap[effectiveLanguage] || effectiveLanguage;

                try {
                    var codeToHighlight = code;
                    var prependedPhpTag = false;

                    // PHP needs <?php tag for proper highlighting
                    if (modeName === 'php' && !code.trim().startsWith('<?')) {
                        codeToHighlight = '<?php\n' + code;
                        prependedPhpTag = true;
                    }

                    var mode = CM.getMode({}, modeName);
                    element.classList.add('cm-s-default');
                    CM.runMode(codeToHighlight, mode, element);

                    // Remove the prepended <?php tag from output
                    if (prependedPhpTag) {
                        var firstChild = element.firstChild;
                        if (firstChild && firstChild.classList && firstChild.classList.contains('cm-meta')) {
                            firstChild.remove();
                            // Also remove the newline text node if present
                            if (element.firstChild && element.firstChild.nodeType === 3 && element.firstChild.textContent === '\n') {
                                element.firstChild.remove();
                            }
                        }
                    } else {
                        if (options.lineNumbers !== false) {
                            this.addLineNumbers(element);
                        }
                        if (effectiveLanguage === 'json') {
                            this.markJsonPropertyTokens(element);
                        }
                    }
                    return;
                } catch (e) {
                    console.warn('[AI Assistant] CodeMirror.runMode failed for mode:', modeName, e);
                }
            }

            // Fallback: plain escaped text
            element.textContent = code;
        },

        addLineNumbers: function(element) {
            // Get current HTML and split into lines
            var html = element.innerHTML;
            var lines = html.split('\n');

            // Build new HTML with line numbers (no newlines between - they're block elements)
            var numberedHtml = lines.map(function(line, i) {
                var lineNum = i + 1;
                return '<span class="ai-line"><span class="ai-line-number">' + lineNum + '</span><span class="ai-line-content">' + (line || ' ') + '</span></span>';
            }).join('');

            element.innerHTML = numberedHtml;
            element.classList.add('ai-code-with-lines');
        },

        getToolCardsContainer: function() {
            return this.getActiveToolCardsGroup();
        },

        getActiveToolCardsGroup: function() {
            var self = this;
            var $messages = $('#ai-assistant-messages');
            var groupId = this.activeToolCardsGroupId;
            var $group = groupId ? $('.ai-tool-cards-group[data-tool-group-id="' + this.escapeAttribute(groupId) + '"]').last() : $();

            if (!$group.length) {
                $group = $messages.children('.ai-tool-cards-group').last();
                if ($group.length && $group.is('.ai-tool-cards-complete') && $group.is(':last-child')) {
                    groupId = $group.attr('data-tool-group-id') || ('tool-group-' + (++this.toolCardsGroupCounter));
                    $group.attr('data-tool-group-id', groupId).addClass('ai-tool-cards-live').attr('open', 'open');
                    this.activeToolCardsGroupId = groupId;
                } else {
                    groupId = 'tool-group-' + (++this.toolCardsGroupCounter);
                    this.activeToolCardsGroupId = groupId;
                    $group = $('<details class="ai-tool-cards-group ai-tool-cards-live" open data-tool-group-id="' + this.escapeAttribute(groupId) + '">' +
                        '<summary class="ai-tool-cards-summary">Tools</summary>' +
                        '</details>');
                    $messages.append($group);
                }
            }

            if (!$group.data('aiToolGroupBound')) {
                $group.data('aiToolGroupBound', true);
                $group.on('click.aiToolGroup focusin.aiToolGroup keydown.aiToolGroup mouseenter.aiToolGroup', function() {
                    $(this).attr('data-user-inspected', '1');
                });
                $group.on('toggle.aiToolGroup', function() {
                    self.updateToolCardsSummaryForGroup($(this));
                });
            }

            return $group;
        },

        getToolCardElement: function(toolId) {
            return $('.ai-tool-card[data-tool-id]').filter(function() {
                return $(this).attr('data-tool-id') === String(toolId);
            }).last();
        },

        toolGroupLabelFromEntries: function(entries) {
            entries = entries || [];
            var count = entries.length;
            var counts = {};
            var order = [];

            entries.forEach(function(entry) {
                var name = this.getToolSummaryName(entry);
                if (!name) {
                    return;
                }
                if (!counts[name]) {
                    counts[name] = 0;
                    order.push(name);
                }
                counts[name]++;
            }, this);

            // translators: %d: Number of tools in the group.
            var label = sprintf(_n('%d tool', '%d tools', count, 'ai-assistant'), count);
            if (!order.length) {
                return label;
            }

            if (count === 1) {
                return label + ': ' + order[0];
            }

            return label + ': ' + order.map(function(name) {
                return counts[name] > 1 ? name + ' x' + counts[name] : name;
            }).join(', ');
        },

        getToolSummaryName: function(entry) {
            if (entry && entry.summaryName) {
                return entry.summaryName;
            }
            var name = entry && entry.name ? entry.name : '';
            var args = entry && (entry.arguments || entry.input) || {};
            if (!name) {
                return '';
            }

            if (name === 'ability') {
                if (args.action === 'list') {
                    return 'ability list' + (args.category ? ' (' + args.category + ')' : '');
                }
                if (args.action === 'get') {
                    return 'ability get' + (args.ability ? ': ' + args.ability : '');
                }
                if (args.action === 'execute') {
                    return this.getAbilityExecutionSummaryName(args);
                }
                return 'ability';
            }

            if (name === 'execute_ability') {
                return this.getAbilityExecutionSummaryName($.extend({}, args, { action: 'execute' }));
            }

            if (name === 'get_ability') {
                return 'ability get' + (args.ability ? ': ' + args.ability : '');
            }

            if (name === 'list_abilities') {
                return 'ability list' + (args.category ? ' (' + args.category + ')' : '');
            }

            return name;
        },

        getAbilityExecutionSummaryName: function(args) {
            args = args || {};
            var input = args.arguments || {};
            var hint = input.username || input.name || input.query || input.group_slug || '';
            return 'ability execute' + (args.ability ? ': ' + args.ability : '') + (hint ? ' (' + hint + ')' : '');
        },

        updateToolCardsSummaryForGroup: function($container, options) {
            options = options || {};
            if (!$container || !$container.length) return;
            var state = this.toolCardsState;
            var entries = [];
            var total = 0;
            var done = 0;

            $container.children('.ai-tool-card').each(function() {
                var $card = $(this);
                var id = $card.attr('data-tool-id');
                total++;
                if (id) {
                    var item = state[String(id)] || {};
                    entries.push(item);
                    var s = item && item.state;
                    if (s === 'completed' || s === 'error' || s === 'skipped') {
                        done++;
                    }
                } else {
                    var summaryName = $card.attr('data-tool-summary-name') || '';
                    var name = $card.find('.ai-tool-card-name').first().text() || '';
                    entries.push({ name: name, summaryName: summaryName });
                    done++;
                }
            });

            if (!entries.length && Object.keys(state).length) {
                Object.keys(state).forEach(function(id) {
                    var item = state[id] || {};
                    entries.push(item);
                    total++;
                    var s = item && item.state;
                    if (s === 'completed' || s === 'error' || s === 'skipped') {
                        done++;
                    }
                });
            }

            var base = this.toolGroupLabelFromEntries(entries);
            $container.toggleClass('ai-tool-cards-complete', done === total && total > 0);
            var $summary = $container.find('> .ai-tool-cards-summary');
            if (!$summary.length) {
                $container.attr('aria-label', done === total && total > 0 ? sprintf(__('%s - complete', 'ai-assistant'), base) : sprintf(__('%1$s - %2$d/%3$d done', 'ai-assistant'), base, done, total));
                return;
            }
            if (done === total && total > 0) {
                $summary.text(sprintf(__('%s - complete', 'ai-assistant'), base));
            } else {
                $summary.text(sprintf(__('%1$s - %2$d/%3$d done', 'ai-assistant'), base, done, total));
            }

            if (options.autoCollapse && done === total && total > 0) {
                this.maybeCollapseToolCardsGroup($container);
            }
        },

        updateToolCardsSummary: function(options) {
            var groupId = this.activeToolCardsGroupId;
            var $container = groupId ? $('.ai-tool-cards-group[data-tool-group-id="' + this.escapeAttribute(groupId) + '"]').last() : $();
            if (!$container.length) {
                $container = $('#ai-assistant-tool-cards');
            }
            this.updateToolCardsSummaryForGroup($container, options);
        },

        maybeCollapseToolCardsGroup: function($container) {
            if (!$container || !$container.length || !$container.is('details')) return;
            if ($container.attr('data-user-inspected') === '1') return;
            if ($container.find(':focus').length) return;
            if ($container.find('.ai-tool-card-pending, .ai-tool-card-checking, .ai-tool-card-executing, .ai-tool-card-generating').length) return;

            $container.removeAttr('open');
        },

        showToolProgress: function(toolName, bytesReceived, toolId, partialInput) {
            toolId = toolId || 'tool-' + toolName;

            if (!this.toolCardsState[toolId]) {
                this.toolCardsState[toolId] = {
                    name: toolName,
                    bytes: 0,
                    state: 'generating',
                    partialDesc: null
                };
                this.addToolCard(toolId, toolName);
            }

            this.toolCardsState[toolId].bytes = bytesReceived;
            this.updateToolCardProgress(toolId, bytesReceived);

            // Try to extract description from partial JSON
            if (partialInput) {
                var desc = this.extractPartialDescription(toolName, partialInput);
                if (desc && desc !== this.toolCardsState[toolId].partialDesc) {
                    this.toolCardsState[toolId].partialDesc = desc;
                    var $card = this.getToolCardElement(toolId);
                    if ($card.length) {
                        $card.find('.ai-tool-card-desc').text(desc);
                    }
                }
                if (typeof this.maybePreflightStreamingFileMutation === 'function') {
                    this.maybePreflightStreamingFileMutation(toolId, toolName, partialInput);
                }
            }
        },

        escapeRegExp: function(value) {
            return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        },

        extractPartialJsonString: function(partialJson, key) {
            var re = new RegExp('"' + this.escapeRegExp(key) + '"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"', 'i');
            var match = String(partialJson || '').match(re);
            if (!match) {
                return '';
            }
            return match[1]
                .replace(/\\"/g, '"')
                .replace(/\\\\/g, '\\');
        },

        extractPartialJsonNumber: function(partialJson, key) {
            var re = new RegExp('"' + this.escapeRegExp(key) + '"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)', 'i');
            var match = String(partialJson || '').match(re);
            return match ? Number(match[1]) : undefined;
        },

        extractPartialToolArgs: function(partialJson, stringKeys, numberKeys) {
            var args = {};
            (stringKeys || []).forEach(function(key) {
                var value = this.extractPartialJsonString(partialJson, key);
                if (value !== '') {
                    args[key] = value;
                }
            }, this);
            (numberKeys || []).forEach(function(key) {
                var value = this.extractPartialJsonNumber(partialJson, key);
                if (value !== undefined) {
                    args[key] = value;
                }
            }, this);
            return args;
        },

        extractPartialDescription: function(toolName, partialJson) {
            var pathMatch, match, args;
            switch (toolName) {
                case 'read_file':
                    args = this.extractPartialToolArgs(
                        partialJson,
                        ['path', 'search'],
                        ['offset', 'max_length', 'before_lines', 'after_lines', 'occurrence']
                    );
                    if (args.path && typeof this.getActionDescription === 'function') {
                        return this.getActionDescription(toolName, args);
                    }
                    break;
                case 'write_file':
                case 'delete_file':
                case 'edit_file':
                    pathMatch = partialJson.match(/"path"\s*:\s*"([^"]+)"/);
                    if (pathMatch) {
                        var verb = toolName === 'write_file' ? 'Write' :
                                   toolName === 'delete_file' ? 'Delete' : 'Edit';
                        return verb + ': ' + pathMatch[1];
                    }
                    break;
                case 'find':
                    args = this.extractPartialToolArgs(
                        partialJson,
                        ['path', 'glob', 'text', 'file_pattern', 'mode'],
                        ['max_results']
                    );
                    if (
                        typeof this.getActionDescription === 'function' &&
                        (args.path || args.glob || args.text || args.file_pattern || args.mode || args.max_results !== undefined)
                    ) {
                        return this.getActionDescription(toolName, args);
                    }
                    break;
                case 'run_php':
                    // Can't really preview code meaningfully
                    return null;
                case 'rest_api':
                    var methodMatch = partialJson.match(/"method"\s*:\s*"([^"]+)"/);
                    pathMatch = partialJson.match(/"path"\s*:\s*"([^"]+)"/);
                    if (methodMatch && pathMatch) {
                        return methodMatch[1].toUpperCase() + ' ' + pathMatch[1];
                    }
                    break;
                case 'search_content':
                    match = partialJson.match(/"needle"\s*:\s*"([^"]+)"/);
                    if (match) {
                        var needle = match[1].substring(0, 30);
                        return 'Search for: "' + needle + (match[1].length > 30 ? '...' : '') + '"';
                    }
                    break;
                case 'db_query':
                    match = partialJson.match(/"sql"\s*:\s*"([^"]+)"/);
                    if (match) {
                        return this.describeSql(match[1].replace(/\\n/g, ' ').replace(/\\t/g, ' '));
                    }
                    break;
                case 'inspect_tool_result':
                    var inspectDesc = 'Inspect cached result';
                    pathMatch = partialJson.match(/"path"\s*:\s*"([^"]+)"/);
                    if (pathMatch) {
                        inspectDesc += ': ' + pathMatch[1];
                    }
                    var inspectLimits = [];
                    match = partialJson.match(/"search"\s*:\s*"([^"]+)"/);
                    if (match) {
                        var inspectSearch = match[1].substring(0, 40);
                        inspectDesc += ' around "' + inspectSearch + (match[1].length > 40 ? '...' : '') + '"';
                        var occurrenceMatch = partialJson.match(/"occurrence"\s*:\s*(\d+)/);
                        if (occurrenceMatch) {
                            inspectLimits.push('match ' + occurrenceMatch[1]);
                        }
                        var beforeMatch = partialJson.match(/"before_lines"\s*:\s*(\d+)/);
                        var afterMatch = partialJson.match(/"after_lines"\s*:\s*(\d+)/);
                        if (beforeMatch || afterMatch) {
                            inspectLimits.push((beforeMatch ? beforeMatch[1] : '0') + ' before/' + (afterMatch ? afterMatch[1] : '0') + ' after');
                        }
                    }
                    var itemOffsetMatch = partialJson.match(/"item_offset"\s*:\s*(\d+)/);
                    var maxItemsMatch = partialJson.match(/"max_items"\s*:\s*(\d+)/);
                    if (itemOffsetMatch || maxItemsMatch) {
                        var itemOffset = itemOffsetMatch ? parseInt(itemOffsetMatch[1], 10) : 0;
                        var maxItems = maxItemsMatch ? parseInt(maxItemsMatch[1], 10) : 0;
                        inspectLimits.push(maxItems > 0 ? 'items ' + itemOffset + '-' + (itemOffset + maxItems - 1) : 'items from ' + itemOffset);
                    } else {
                        var offsetMatch = partialJson.match(/"offset"\s*:\s*(\d+)/);
                        var maxLengthMatch = partialJson.match(/"max_length"\s*:\s*(\d+)/);
                        if (offsetMatch || maxLengthMatch) {
                            var textOffset = offsetMatch ? parseInt(offsetMatch[1], 10) : 0;
                            var maxLength = maxLengthMatch ? parseInt(maxLengthMatch[1], 10) : 0;
                            inspectLimits.push(maxLength > 0 ? 'chars ' + textOffset + '-' + (textOffset + maxLength - 1) : 'offset ' + textOffset);
                        }
                    }
                    if (inspectLimits.length) {
                        inspectDesc += ' (' + inspectLimits.join(', ') + ')';
                    }
                    return inspectDesc;
                case 'ability':
                case 'execute_ability':
                    match = partialJson.match(/"ability"\s*:\s*"([^"]+)"/);
                    if (match) {
                        var abilityDesc = 'Execute: ' + match[1];
                        var argMatches = partialJson.match(/"(?:query|name|username|group_slug)"\s*:\s*"([^"]+)"/);
                        if (argMatches) abilityDesc += ' (' + argMatches[1] + ')';
                        return abilityDesc;
                    }
                    break;
            }
            return null;
        },

        addToolCard: function(toolId, toolName) {
            var $container = this.getToolCardsContainer();
            var description = this.getActionDescription(toolName, {});
            var escapedToolId = this.escapeAttribute(toolId);

            var $card = $('<div class="ai-tool-card ai-tool-card-generating" data-tool-id="' + escapedToolId + '">' +
                '<div class="ai-tool-card-header">' +
                '<span class="ai-tool-card-spinner"></span>' +
                '<span class="ai-tool-card-name">' + this.escapeHtml(toolName) + '</span>' +
                '<span class="ai-tool-card-status">Generating...</span>' +
                '<span class="ai-tool-card-size">0 B</span>' +
                '</div>' +
                '<div class="ai-tool-card-desc">' + this.escapeHtml(description) + '</div>' +
                '<div class="ai-tool-card-preview"></div>' +
                '<div class="ai-tool-card-actions"></div>' +
                '</div>');

            $container.append($card);
            this.updateToolCardsSummary({ autoCollapse: false });
            this.moveAiChangesSuggestionToEnd();
            this.scrollToBottom();
        },

        updateToolCardProgress: function(toolId, bytes) {
            if (this.toolCardsState[toolId]) {
                this.toolCardsState[toolId].bytes = bytes;
            }
            var $card = this.getToolCardElement(toolId);
            if ($card.length) {
                $card.find('.ai-tool-card-size').text(this.formatBytes(bytes));
            }
        },

        updateToolCardDescription: function(toolId, toolName, args) {
            var $card = this.getToolCardElement(toolId);

            // Create card if it doesn't exist (for providers that report tools at completion)
            if (!$card.length) {
                this.showToolProgress(toolName, JSON.stringify(args || {}).length, toolId);
                $card = this.getToolCardElement(toolId);
            }

            if ($card.length) {
                if (this.toolCardsState[toolId]) {
                    this.toolCardsState[toolId].arguments = args;
                }
                var description = this.getActionDescription(toolName, args);
                $card.attr('data-tool-summary-name', this.getToolSummaryName({ name: toolName, arguments: args || {} }));
                $card.find('.ai-tool-card-desc').text(description);

                // Show size now that tool is fully received
                var argsStr = JSON.stringify(args || {});
                var bytes = argsStr.length;
                $card.find('.ai-tool-card-size').text(this.formatBytes(bytes));

                var preview = this.getActionContentPreview(toolName, args);
                if (preview) {
                    var previewLabel = preview.isEdit ? 'Show changes' : 'Show content';
                    var contentStr = typeof preview.content === 'string' ? preview.content : String(preview.content || '');
                    contentStr = contentStr.trim();
                    var lineCount = (contentStr.match(/\n/g) || []).length + 1;
                    var autoExpand = lineCount <= 5;
                    var previewHtml = '<div class="ai-action-preview' + (autoExpand ? ' expanded' : '') + '"' +
                        ' data-language="' + (preview.language || '') + '"' +
                        ' data-is-edit="' + (preview.isEdit ? '1' : '0') + '">' +
                        '<button type="button" class="ai-action-preview-toggle">' +
                        '<span class="ai-action-preview-icon" aria-hidden="true">&gt;</span>' +
                        previewLabel + ' (' + lineCount + ' line' + (lineCount !== 1 ? 's' : '') + ')</button>' +
                        '<div class="ai-action-preview-content"><pre class="ai-code-preview"></pre></div>' +
                        '</div>';
                    $card.find('.ai-tool-card-preview').html(previewHtml);

                    var $pre = $card.find('.ai-code-preview');
                    this.highlightCode($pre[0], contentStr, preview.language, preview.isEdit);
                }
            }
        },

        formatDelegateLiveInput: function(input) {
            return this.formatDelegateToolCallInput(input);
        },

        updateDelegateToolCardDetails: function(toolId, event, details) {
            if (!toolId) {
                return;
            }

            var state = this.toolCardsState[toolId];
            if (!state) {
                return;
            }

            var delegate = state.delegate || {
                task_type: '',
                status: '',
                round: 0,
                available_tools: [],
                tool_calls: []
            };
            state.delegate = delegate;

            switch (event) {
                case 'start':
                    delegate.task_type = details.task_type || delegate.task_type;
                    delegate.status = 'Starting subagent';
                    delegate.available_tools = details.available_tools || delegate.available_tools;
                    delegate.max_rounds = details.max_rounds || delegate.max_rounds;
                    delegate.request = details.request || '';
                    delegate.target = details.target || '';
                    break;
                case 'round_response':
                    delegate.round = details.round || delegate.round;
                    delegate.status = 'Round ' + delegate.round + ': ' + ((details.tool_calls || []).length || 0) + ' tool call' + (((details.tool_calls || []).length || 0) === 1 ? '' : 's');
                    delegate.pending_tool_calls = details.tool_calls || [];
                    break;
                case 'tool_result':
                    delegate.status = 'Ran ' + (details.tool || 'tool');
                    delegate.tool_calls.push({
                        round: details.round || delegate.round,
                        name: details.tool || 'tool',
                        input: details.input || {},
                        success: !!details.success
                    });
                    break;
                case 'final_synthesis_start':
                    delegate.status = 'Synthesizing final report';
                    delegate.final_synthesis = true;
                    break;
                case 'final_synthesis_response':
                    delegate.status = 'Final report received';
                    break;
                case 'complete':
                    delegate.status = 'Completed';
                    delegate.round_limit_reached = !!(details.omitted && details.omitted.round_limit_reached);
                    break;
            }

            this.renderDelegateToolCardDetails(toolId);
        },

        formatDelegateLiveMeta: function(delegate) {
            var meta = [];
            if (delegate.task_type) {
                meta.push(delegate.task_type);
            }
            if (delegate.round) {
                meta.push('round ' + delegate.round + (delegate.max_rounds ? '/' + delegate.max_rounds : ''));
            } else if (delegate.max_rounds) {
                meta.push('round budget: ' + delegate.max_rounds);
            }
            if (delegate.available_tools && delegate.available_tools.length) {
                meta.push('available tools: ' + delegate.available_tools.join(', '));
            }

            return meta.join(' - ');
        },

        renderDelegateToolCardDetails: function(toolId) {
            var state = this.toolCardsState[toolId];
            var delegate = state && state.delegate;
            var $card = this.getToolCardElement(toolId);
            if (!$card.length || !delegate) {
                return;
            }

            var $preview = $card.find('.ai-tool-card-preview');
            var $details = $('<div class="ai-delegate-live"></div>');
            var meta = this.formatDelegateLiveMeta(delegate);

            $('<div class="ai-delegate-live-status"></div>')
                .text(delegate.status || 'Running subagent')
                .appendTo($details);
            if (meta) {
                $('<div class="ai-delegate-live-meta"></div>')
                    .text(meta)
                    .appendTo($details);
            }

            var visibleCalls = (delegate.tool_calls || []).slice(-6);
            if (visibleCalls.length) {
                var $list = $('<ul class="ai-delegate-live-calls"></ul>');
                visibleCalls.forEach(function(call) {
                    var input = this.formatDelegateLiveInput(call.input);
                    $('<li></li>')
                        .text('r' + (call.round || '?') + ' ' + call.name + (input ? ' ' + input : '') + ' - ' + (call.success ? 'ok' : 'failed'))
                        .appendTo($list);
                }, this);
                $details.append($list);
            }

            $preview.empty().append($details);
        },

        setToolCardState: function(toolId, state, options) {
            options = options || {};
            var $card = this.getToolCardElement(toolId);
            if (!$card.length) return;

            $card.removeClass('ai-tool-card-generating ai-tool-card-ready ai-tool-card-checking ai-tool-card-pending ai-tool-card-executing ai-tool-card-completed ai-tool-card-error ai-tool-card-skipped');
            $card.addClass('ai-tool-card-' + state);

            var $status = $card.find('.ai-tool-card-status');
            var $actions = $card.find('.ai-tool-card-actions');
            var $spinner = $card.find('.ai-tool-card-spinner');

            switch (state) {
                case 'ready':
                    $status.text(__('Ready', 'ai-assistant'));
                    $spinner.hide();
                    $actions.empty();
                    break;
                case 'checking':
                    $status.text(options.message || __('Checking ability...', 'ai-assistant'));
                    $spinner.show();
                    $actions.empty();
                    $card.find('.ai-tool-params, .ai-ability-approval-slot, .ai-ability-approval-details').remove();
                    break;
                case 'pending':
                    $status.text(__('Waiting for approval', 'ai-assistant'));
                    $spinner.hide();
                    var cardState = this.toolCardsState[toolId];
                    var $params = $card.find('.ai-tool-params');
                    if (!$params.length && this.toolCardsState[toolId] && this.toolCardsState[toolId].arguments) {
                        var pendingArgs = this.toolCardsState[toolId].arguments;
                        var cardName = this.toolCardsState[toolId].name;
                        // Skip Parameters block if a content preview already shows the arguments
                        var hasPreview = !!this.getActionContentPreview(cardName, pendingArgs);
                        if (!hasPreview) {
                            var pendingArgsJson = JSON.stringify(pendingArgs, null, 2);
                            if (pendingArgsJson !== 'null') {
                                $params = $('<details class="ai-tool-params"><summary></summary><pre></pre></details>');
                                $params.find('summary').text(__('Parameters', 'ai-assistant'));
                                $params.find('pre').text(pendingArgsJson);
                                $card.find('.ai-tool-card-actions').before($params);
                            }
                        }
                    }
                    $card.find('.ai-ability-approval-slot').remove();
                    $card.find('.ai-tool-card-desc .ai-ability-info-toggle').remove();
                    var hasAbilityDetails = !!(cardState && cardState.abilityDetails);
                    if (hasAbilityDetails) {
                        $card.find('.ai-tool-card-desc').append(
                            $('<button class="ai-ability-info-toggle" type="button" aria-expanded="false"></button>')
                                .attr('aria-label', __('Show ability details', 'ai-assistant'))
                                .text(__("What's this?", 'ai-assistant'))
                                .attr('data-tool-id', toolId)
                        );
                        $card.find('.ai-tool-card-actions').before(
                            $('<div class="ai-ability-approval-slot" hidden></div>').attr('data-tool-id', toolId)
                        );
                    }
                    var isAbilityExecute = cardState && cardState.name === 'ability' &&
                        cardState.arguments && cardState.arguments.action === 'execute' &&
                        cardState.arguments.ability;
                    var isRestApiWrite = cardState && cardState.name === 'rest_api' &&
                        cardState.arguments && (cardState.arguments.method || 'GET').toUpperCase() !== 'GET';
                    var restApiPattern = isRestApiWrite
                        ? (cardState.arguments.method || 'POST').toUpperCase() + ' ' + (cardState.arguments.path || '/')
                        : '';
                    var escapedToolId = this.escapeAttribute(toolId);
                    $actions.html(
                        '<button class="ai-tool-approve ai-approve-btn" data-tool-id="' + escapedToolId + '">' + this.escapeHtml(__('Approve', 'ai-assistant')) + '</button>' +
                        (isAbilityExecute ? '<button class="ai-tool-approve-always ai-always-approve-btn" data-tool-id="' + escapedToolId + '" data-ability="' + this.escapeAttribute(cardState.arguments.ability) + '">' + this.escapeHtml(__('Always approve', 'ai-assistant')) + '</button>' : '') +
                        (isRestApiWrite ? '<button class="ai-tool-approve-always ai-always-approve-btn" data-tool-id="' + escapedToolId + '" data-rest-api="' + this.escapeAttribute(restApiPattern) + '">' + this.escapeHtml(__('Always approve', 'ai-assistant')) + '</button>' : '') +
                        '<button class="ai-tool-skip ai-skip-btn" data-tool-id="' + escapedToolId + '">' + this.escapeHtml(__('Skip', 'ai-assistant')) + '</button>'
                    );
                    break;
                case 'executing':
                    $status.text(__('Executing...', 'ai-assistant'));
                    $spinner.show();
                    $actions.empty();
                    $card.find('.ai-tool-params, .ai-ability-approval-slot, .ai-ability-approval-details').remove();
                    break;
                case 'completed':
                    $status.text(options.message || __('Completed', 'ai-assistant'));
                    $spinner.hide();
                    $actions.empty();
                    $card.find('.ai-tool-card-size').hide();
                    if (options.output) {
                        var toolCardName = this.toolCardsState[toolId] && this.toolCardsState[toolId].name;
                        var toolCardInput = this.toolCardsState[toolId] && this.toolCardsState[toolId].arguments;
                        this.renderToolResultOutput($card, toolCardName, options.output, toolCardInput || {});
                    }
                    break;
                case 'error':
                    $status.text(options.message || __('Error', 'ai-assistant'));
                    $spinner.hide();
                    $actions.empty();
                    if (options.output) {
                        var errorToolCardName = this.toolCardsState[toolId] && this.toolCardsState[toolId].name;
                        var errorToolCardInput = this.toolCardsState[toolId] && this.toolCardsState[toolId].arguments;
                        this.showAiChangesSuggestion(errorToolCardName, errorToolCardInput || {}, options.output);
                    }
                    break;
                case 'skipped':
                    $status.text(__('Skipped by user', 'ai-assistant'));
                    $spinner.hide();
                    $actions.empty();
                    $card.find('.ai-tool-params, .ai-ability-approval-slot, .ai-ability-approval-details').remove();
                    break;
            }

            if (this.toolCardsState[toolId]) {
                this.toolCardsState[toolId].state = state;
            }

            this.updateToolCardsSummary({ autoCollapse: !!this.streamComplete });
            this.scrollToBottom();
        },

        archiveToolCards: function(options) {
            options = options || {};
            var self = this;
            var state = this.toolCardsState || {};

            Object.keys(state).forEach(function(toolId) {
                var cardState = state[toolId] && state[toolId].state;
                var $card = self.getToolCardElement(toolId);
                if (!$card.length) {
                    return;
                }

                if (options.removeIncomplete !== false && cardState === 'generating') {
                    $card.remove();
                    return;
                }

                $card.attr('data-tool-history-id', toolId).removeAttr('data-tool-id');
            });

            var groupId = this.activeToolCardsGroupId;
            if (groupId) {
                var $activeGroup = $('.ai-tool-cards-group[data-tool-group-id="' + this.escapeAttribute(groupId) + '"]').last();
                if ($activeGroup.length) {
                    if (!$activeGroup.children('.ai-tool-card').length) {
                        $activeGroup.remove();
                    } else {
                        $activeGroup.removeClass('ai-tool-cards-live');
                        this.updateToolCardsSummaryForGroup($activeGroup, { autoCollapse: false });
                        $activeGroup.off('.aiToolGroup').removeData('aiToolGroupBound');
                        this.maybeCollapseToolCardsGroup($activeGroup);
                    }
                }
            }

            this.toolCardsState = {};
            this.activeToolCardsGroupId = '';

            $('#ai-assistant-tool-cards').each(function() {
                var $container = $(this);
                $container.children('.ai-tool-card').insertBefore($container);
                $container.remove();
            });
        },

        clearToolCards: function() {
            this.archiveToolCards({ removeIncomplete: true });
        },

        hideToolProgress: function() {
            // Legacy compatibility - now just clears incomplete cards
            var self = this;
            Object.keys(this.toolCardsState).forEach(function(toolId) {
                if (self.toolCardsState[toolId].state === 'generating') {
                    self.getToolCardElement(toolId).remove();
                    delete self.toolCardsState[toolId];
                }
            });
        },

        getReadFileInteger: function(value) {
            var number = parseInt(value, 10);
            return Number.isFinite(number) ? number : null;
        },

        getReadFileRequestKey: function(input, fallbackPath) {
            input = input || {};
            var path = input.path || fallbackPath || '';
            var key = {
                path: String(path || '').replace(/^\/+|\/+$/g, '')
            };
            var value;

            if (input.search) {
                key.search = String(input.search);
                value = this.getReadFileInteger(input.occurrence);
                if (value !== null && value > 1) {
                    key.occurrence = value;
                }
                value = this.getReadFileInteger(input.before_lines);
                if (value !== null && value > 0) {
                    key.before_lines = value;
                }
                value = this.getReadFileInteger(input.after_lines);
                if (value !== null && value !== 80) {
                    key.after_lines = value;
                }
            } else if (input.offset !== undefined) {
                value = this.getReadFileInteger(input.offset);
                if (value !== null && value > 0) {
                    key.offset = value;
                }
            }

            value = this.getReadFileInteger(input.max_length);
            if (value !== null && value !== 65536) {
                key.max_length = value;
            }

            return JSON.stringify(key);
        },

        deduplicateFileReads: function(newResults) {
            var self = this;
            var newReadKeys = {};
            newResults.forEach(function(r) {
                if (r.name === 'read_file' && r.success && r.result && r.result.path) {
                    newReadKeys[self.getReadFileRequestKey(r.input || r.result || {}, r.result.path)] = r.id;
                }
            });

            if (Object.keys(newReadKeys).length === 0) return;

            var oldToolIds = new Set();

            this.messages.forEach(function(msg) {
                if (msg.role === 'assistant' && Array.isArray(msg.content)) {
                    msg.content.forEach(function(block) {
                        var input = block.input || block.arguments || {};
                        var key = self.getReadFileRequestKey(input, input.path);
                        if (block.type === 'tool_use' && block.name === 'read_file' &&
                            input.path && newReadKeys[key] &&
                            block.id !== newReadKeys[key]) {
                            oldToolIds.add(block.id);
                        }
                    });
                }
            });

            if (oldToolIds.size === 0) return;

            this.messages = this.messages.map(function(msg) {
                if (msg.role === 'assistant' && Array.isArray(msg.content)) {
                    msg.content = msg.content.filter(function(block) {
                        return !(block.type === 'tool_use' && oldToolIds.has(block.id));
                    });
                }
                if (msg.role === 'user' && Array.isArray(msg.content)) {
                    msg.content = msg.content.filter(function(block) {
                        return !(block.type === 'tool_result' && oldToolIds.has(block.tool_use_id));
                    });
                }
                if (msg.role === 'tool' && oldToolIds.has(msg.tool_call_id)) {
                    return null;
                }
                return msg;
            }).filter(function(msg) {
                if (msg === null) return false;
                if (Array.isArray(msg.content) && msg.content.length === 0) return false;
                return true;
            });
        }
    });

})(jQuery);
