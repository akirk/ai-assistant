(function($) {
    'use strict';

    var __ = window.wp.i18n.__;
    var _n = window.wp.i18n._n;
    var sprintf = window.wp.i18n.sprintf;

    $.extend(window.aiAssistant, {
        getMessageTimestamp: window.aiAssistant.getMessageTimestamp || function() {
            return Date.now ? Date.now() : new Date().getTime();
        },

        createStoredMessage: window.aiAssistant.createStoredMessage || function(role, content, extra) {
            var message = $.extend({
                role: role,
                content: content,
                _ts: this.getMessageTimestamp()
            }, extra || {});

            if (!message._ts) {
                message._ts = this.getMessageTimestamp();
            }

            return message;
        },

        getDestructiveTools: function() {
            var config = typeof aiAssistantConfig !== 'undefined' ? aiAssistantConfig : {};
            return Array.isArray(config.destructiveTools) ? config.destructiveTools.slice() : [];
        },

        processToolCalls: function(toolCalls, provider, stopReason) {
            if (this.conversationReadOnly) return;
            var self = this;
            var destructiveTools = this.getDestructiveTools();

            var needsConfirmation = [];
            var executeImmediately = [];

            // Deduplicate tool calls with identical name + arguments (local models repeat themselves)
            var seen = {};
            var duplicateIds = {};
            toolCalls = toolCalls.filter(function(tc) {
                var key = tc.name + '|' + JSON.stringify(tc.arguments);
                if (seen[key]) { duplicateIds[tc.id] = true; return false; }
                seen[key] = true;
                return true;
            });
            // Remove tool cards for dropped duplicates silently
            Object.keys(duplicateIds).forEach(function(id) {
                if (self.getToolCardElement) {
                    self.getToolCardElement(id).remove();
                } else {
                    $('[data-tool-id="' + id + '"]').remove();
                }
                if (self.toolCardsState) delete self.toolCardsState[id];
            });

            var pickImageSeen = false;
            var deniedPickImageResults = [];
            toolCalls = toolCalls.filter(function(tc) {
                if (tc.name !== 'pick_image') {
                    return true;
                }
                if (!pickImageSeen) {
                    pickImageSeen = true;
                    return true;
                }

                var result = self.getMultiplePickImageToolResult(tc.id, tc.arguments || {});
                deniedPickImageResults.push(result);
                self.updateToolCardDescription(tc.id, tc.name, tc.arguments);
                self.setToolCardState(tc.id, 'error', { message: result.result.error });
                return false;
            });
            if (deniedPickImageResults.length > 0) {
                this.pendingToolResults = this.pendingToolResults.concat(deniedPickImageResults);
            }

            // Build set of valid tool IDs from this batch
            var validToolIds = {};
            toolCalls.forEach(function(tc) {
                validToolIds[tc.id] = true;
            });

            // Mark any stale "generating" cards as truncated/interrupted
            // (they were incomplete when the stream ended)
            if (this.toolCardsState) {
                Object.keys(this.toolCardsState).forEach(function(toolId) {
                    if (!validToolIds[toolId] && self.toolCardsState[toolId].state === 'generating') {
                        var message = 'Interrupted';
                        if (stopReason === 'max_tokens') {
                            message = 'Truncated (max tokens)';
                        } else if (stopReason === 'end_turn') {
                            message = 'Incomplete';
                        }
                        console.warn('[AI Assistant] Tool marked as ' + message + ':', {
                            toolId: toolId,
                            toolState: self.toolCardsState[toolId],
                            stopReason: stopReason
                        });
                        self.setToolCardState(toolId, 'error', { message: message });
                    }
                });
            }

            toolCalls.forEach(function(tc) {
                tc.arguments = self.normalizeToolArguments(tc.name, tc.arguments || {});

                // Ensure card exists with proper description
                self.updateToolCardDescription(tc.id, tc.name, tc.arguments);

                if (self.autoApproveMode || self.yoloMode || destructiveTools.indexOf(tc.name) < 0 ||
                           (tc.name === 'ability' && tc.arguments && tc.arguments.action !== 'execute') ||
                           self.isAbilityAutoApproved(tc) ||
                           self.isRestApiAutoApproved(tc)) {
                    executeImmediately.push(tc);
                } else {
                    needsConfirmation.push(tc);
                }
            });

            if (needsConfirmation.length > 0) {
                needsConfirmation.forEach(function(tc) {
                    var state = self.isAbilityExecutionToolCall(tc) ? 'checking' : 'pending';
                    self.setToolCardState(tc.id, state);
                });

                this.prepareActionsForApproval(needsConfirmation.map(function(tc) {
                    return {
                        id: tc.id,
                        tool: tc.name,
                        arguments: tc.arguments,
                        description: self.getActionDescription(tc.name, tc.arguments),
                        provider: provider
                    };
                })).then(function(preflight) {
                    var autoApprovedActions = [];
                    var approvalActions = preflight.actions.filter(function(action) {
                        if (self.isActionAutoApproved(action)) {
                            autoApprovedActions.push(action);
                            return false;
                        }
                        return true;
                    });
                    var deniedResults = preflight.deniedResults;

                    if (deniedResults.length > 0) {
                        self.pendingToolResults = self.pendingToolResults.concat(deniedResults);
                    }

                    if (autoApprovedActions.length > 0) {
                        self.executeApprovedActions(autoApprovedActions, provider);
                    }

                    if (approvalActions.length > 0) {
                        approvalActions.forEach(function(action) {
                            self.setToolCardState(action.id, 'pending');
                        });
                        self.pendingActions = approvalActions;
                        if (approvalActions.length > 1) {
                            self.showPendingActionsHeader();
                        }
                        self.showToolApprovalModal();
                    }

                    if (executeImmediately.length > 0) {
                        executeImmediately.forEach(function(tc) {
                            self.setToolCardState(tc.id, 'executing');
                        });
                        self.executeTools(executeImmediately, provider);
                        return;
                    }

                    if (deniedResults.length > 0) {
                        self.handleToolResults([], provider);
                    } else if (autoApprovedActions.length === 0) {
                        self.setLoading(false);
                    }
                });
            } else if (executeImmediately.length === 0) {
                if (deniedPickImageResults.length > 0) {
                    this.handleToolResults([], provider);
                    return;
                }
                this.verifyPendingPluginRecoveryCandidate().then(function() {
                    self.setLoading(false);
                }).catch(function() {
                    self.setLoading(false);
                });
            } else {
                executeImmediately.forEach(function(tc) {
                    self.setToolCardState(tc.id, 'executing');
                });
                this.executeTools(executeImmediately, provider);
            }
        },

        getMultiplePickImageToolResult: function(toolId, args) {
            return {
                id: toolId,
                name: 'pick_image',
                input: args || {},
                result: {
                    error: 'Multiple image picker requests in one response are not supported because they ask the user to make several interactive choices at once.',
                    code: 'multiple_pick_image_calls',
                    instruction: 'Call pick_image once, wait for the selected image result, then decide whether another image is actually needed.'
                },
                success: false
            };
        },

        normalizeToolArguments: function(toolName, args) {
            if (!args || typeof args !== 'object' || Array.isArray(args)) {
                return args || {};
            }

            if (toolName === 'edit_file' && typeof args.edits === 'string') {
                var cleaned = args.edits.replace(/\s*<\/invoke>\s*$/i, '');
                if (cleaned !== args.edits) {
                    try {
                        var parsed = JSON.parse(cleaned);
                        if (
                            Array.isArray(parsed) ||
                            (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
                        ) {
                            return Object.assign({}, args, { edits: parsed });
                        }
                    } catch (e) {
                        // Leave the original malformed value in place so the file endpoint rejects it.
                    }
                }
            }

            return args;
        },

        executeTools: function(toolCalls, provider) {
            if (this.conversationReadOnly) return;
            var self = this;
            var promises = toolCalls.map(function(tc) {
                self.setToolCardState(tc.id, 'executing');
                var beforeExecute = self.isWordPressBackedToolCall(tc)
                    ? self.verifyPendingPluginRecoveryCandidate()
                    : Promise.resolve(null);
                return beforeExecute.then(function(recovery) {
                    if (recovery) {
                        return {
                            id: tc.id,
                            name: tc.name || tc.tool,
                            input: tc.arguments || {},
                            success: false,
                            result: {
                                error: 'WordPress failed after plugin file changes; the plugin was automatically emergency-disabled before running this tool.',
                                skipped: true,
                                recovery: recovery
                            }
                        };
                    }
                    return self.executeSingleTool(tc, provider);
                });
            });

            Promise.all(promises).then(function(results) {
                return self.verifyPluginFileMutationResults(results);
            }).then(function(results) {
                return self.verifyActivatedPluginResults(results);
            }).then(function(results) {
                results.forEach(function(result) {
                    if (result.success) {
                        var successOptions = result.name === 'navigate'
                            ? { message: 'Suggestion shown' }
                            : { output: self.getResolvedToolResultForProviderDisplay(result, provider) };
                        self.setToolCardState(result.id, 'completed', successOptions);
                    } else {
                        var errorMsg = result.result?.error || 'Failed';
                        self.setToolCardState(result.id, 'error', { message: errorMsg, output: result.result });
                    }
                });
                self.handleToolResults(results, provider);
            }).catch(function(error) {
                self.setLoading(false);
                self.addMessage('error', 'Tool execution error: ' + error.message);
            });
        },

        isWordPressBackedToolCall: function(toolCall) {
            var toolName = toolCall && (toolCall.name || toolCall.tool);
            if (!toolName) {
                return false;
            }

            if (
                toolName === 'get_page_snippet' ||
                toolName === 'summarize_conversation' ||
                toolName === 'inspect_tool_result' ||
                toolName === 'pick_image' ||
                this.canUseFileToolEndpoint(toolName)
            ) {
                return false;
            }

            return true;
        },

        rememberPluginRecoveryCandidateFromFileResult: function(result) {
            var candidate = this.getPluginRecoveryCandidateFromFileResult(result);
            if (!candidate) {
                return;
            }

            this.pendingPluginRecoveryCandidate = candidate;
        },

        getPluginRecoveryCandidateFromFileResult: function(result) {
            if (!result || !result.success) {
                return null;
            }

            var toolName = result.name || result.tool;
            if (['write_file', 'edit_file', 'delete_file'].indexOf(toolName) < 0) {
                return null;
            }

            var path = result.result && result.result.path;
            var candidate = this.getPluginCandidateFromPath(path);
            if (!candidate) {
                return null;
            }

            candidate.changed_path = path;
            candidate.changed_paths = [path];
            candidate.source_tool = toolName;
            candidate.recorded_at = Date.now();
            return candidate;
        },

        getPluginRecoveryCandidatesFromFileResults: function(results) {
            var self = this;
            var seen = {};
            var candidates = [];

            (results || []).forEach(function(result) {
                var candidate = self.getPluginRecoveryCandidateFromFileResult(result);
                if (!candidate) {
                    return;
                }

                var key = candidate.plugin_slug + '|' + (candidate.plugin_file || '');
                if (seen[key]) {
                    seen[key].changed_paths.push(candidate.changed_path);
                    seen[key].source_tool = candidate.source_tool;
                    seen[key].recorded_at = candidate.recorded_at;
                    return;
                }

                seen[key] = candidate;
                candidates.push(candidate);
            });

            return candidates;
        },

        verifyPluginFileMutationResults: function(results) {
            var self = this;
            var candidates = this.getPluginRecoveryCandidatesFromFileResults(results);

            if (candidates.length === 0) {
                return Promise.resolve(results);
            }

            this.pendingPluginRecoveryCandidate = candidates[candidates.length - 1];

            return this.verifyWpok().then(function(wpok) {
                if (wpok) {
                    self.pendingPluginRecoveryCandidate = null;
                    return results;
                }

                var recoveryChecks = candidates.map(function(candidate) {
                    return self.emergencyDeactivateActivatedPlugin(candidate).then(function(recovery) {
                        recovery.changed_paths = candidate.changed_paths;
                        recovery.source_tool = candidate.source_tool;
                        return {
                            candidate: candidate,
                            success: true,
                            recovery: recovery
                        };
                    }).catch(function(error) {
                        return {
                            candidate: candidate,
                            success: false,
                            error: error.message || 'Emergency disable failed'
                        };
                    });
                });

                return Promise.all(recoveryChecks).then(function(recoveries) {
                    var recoveriesBySlug = {};
                    recoveries.forEach(function(item) {
                        recoveriesBySlug[item.candidate.plugin_slug] = item;
                    });

                    self.pendingPluginRecoveryCandidate = null;

                    return results.map(function(result) {
                        var candidate = self.getPluginRecoveryCandidateFromFileResult(result);
                        if (!candidate) {
                            return result;
                        }

                        var recovery = recoveriesBySlug[candidate.plugin_slug];
                        var recovered = recovery && recovery.success;
                        var nextResult = {
                            error: recovered
                                ? 'Plugin file change broke WordPress; the affected plugin was automatically emergency-disabled.'
                                : 'Plugin file change broke WordPress, and automatic emergency disable failed: ' + ((recovery && recovery.error) || 'Unknown error'),
                            file_result: result.result,
                            changed_path: candidate.changed_path
                        };

                        if (recovered) {
                            nextResult.recovery = recovery.recovery;
                        } else if (recovery && recovery.error) {
                            nextResult.recovery_error = recovery.error;
                        }

                        return {
                            id: result.id,
                            name: result.name,
                            input: result.input,
                            success: false,
                            result: nextResult
                        };
                    });
                });
            });
        },

        getPluginCandidateFromPath: function(path) {
            path = String(path || '').replace(/\\/g, '/').replace(/^\/+/, '');
            var match = path.match(/^plugins\/([^/]+)(?:\/|$)/);
            if (!match) {
                return null;
            }

            var pluginSlug = this.extractPluginSlug(match[1], '');
            if (!pluginSlug || pluginSlug === 'ai-assistant') {
                return null;
            }

            return {
                plugin_slug: pluginSlug,
                plugin_file: ''
            };
        },

        verifyPendingPluginRecoveryCandidate: function() {
            var self = this;
            var candidate = this.pendingPluginRecoveryCandidate;
            if (!candidate) {
                return Promise.resolve(null);
            }

            return this.verifyWpok().then(function(wpok) {
                if (wpok) {
                    self.pendingPluginRecoveryCandidate = null;
                    return null;
                }

                return self.emergencyDeactivateActivatedPlugin(candidate).then(function(recovery) {
                    self.pendingPluginRecoveryCandidate = null;
                    recovery.changed_path = candidate.changed_path;
                    recovery.source_tool = candidate.source_tool;
                    return recovery;
                }).catch(function(error) {
                    throw error;
                });
            });
        },

        verifyActivatedPluginResults: function(results) {
            var self = this;
            var checks = results.map(function(result) {
                var candidate = self.getActivatedPluginCandidate(result);
                if (!candidate) {
                    return Promise.resolve(result);
                }

                return self.verifyWpok().then(function(wpok) {
                    if (wpok) {
                        return result;
                    }

                    return self.emergencyDeactivateActivatedPlugin(candidate).then(function(recovery) {
                        return {
                            id: result.id,
                            name: result.name,
                            input: result.input,
                            success: false,
                            result: {
                                error: 'Plugin activation broke WordPress and the plugin was automatically emergency-disabled.',
                                activation_result: result.result,
                                recovery: recovery
                            }
                        };
                    }).catch(function(error) {
                        return {
                            id: result.id,
                            name: result.name,
                            input: result.input,
                            success: false,
                            result: {
                                error: 'Plugin activation broke WordPress, and automatic emergency disable failed: ' + error.message,
                                activation_result: result.result
                            }
                        };
                    });
                });
            });

            return Promise.all(checks);
        },

        getActivatedPluginCandidate: function(toolResult) {
            if (!toolResult || !toolResult.success) {
                return null;
            }

            var toolName = toolResult.name || toolResult.tool;
            var input = toolResult.input || {};
            var result = toolResult.result || {};

            if (toolName === 'install_plugin' && input.activate) {
                var active = result.active === true ||
                    result.status === 'activated' ||
                    result.status === 'installed_and_activated';
                if (!active) {
                    return null;
                }

                return {
                    plugin_slug: this.extractPluginSlug(input.slug || '', result.plugin_file || ''),
                    plugin_file: result.plugin_file || ''
                };
            }

            if (toolName === 'ability' && input.action === 'execute' && input.ability === 'ai/create-wp-app') {
                var abilityResult = result.result || result;
                if (!abilityResult || abilityResult.activated !== true) {
                    return null;
                }

                return {
                    plugin_slug: abilityResult.plugin_slug || '',
                    plugin_file: ''
                };
            }

            return null;
        },

        extractPluginSlug: function(slug, pluginFile) {
            slug = String(slug || '').trim();
            if (slug && /^[a-z0-9][a-z0-9-]*$/i.test(slug)) {
                return slug.toLowerCase();
            }

            pluginFile = String(pluginFile || '').replace(/\\/g, '/').replace(/^\/+/, '');
            if (!pluginFile) {
                return '';
            }

            if (pluginFile.indexOf('/') !== -1) {
                return pluginFile.split('/')[0].toLowerCase();
            }

            return pluginFile.replace(/\.php$/i, '').toLowerCase();
        },

        verifyWpok: function() {
            if (!window.aiAssistantConfig || !aiAssistantConfig.ajaxUrl || !aiAssistantConfig.nonce) {
                return Promise.resolve(true);
            }

            return new Promise(function(resolve) {
                $.ajax({
                    url: aiAssistantConfig.ajaxUrl,
                    type: 'POST',
                    dataType: 'json',
                    global: false,
                    timeout: 5000,
                    data: {
                        action: 'ai_assistant_wpok',
                        _wpnonce: aiAssistantConfig.nonce
                    },
                    success: function(response) {
                        resolve(!!(response && response.success));
                    },
                    error: function() {
                        resolve(false);
                    }
                });
            });
        },

        emergencyDeactivateActivatedPlugin: function(candidate) {
            if (!candidate || !candidate.plugin_slug || candidate.plugin_slug === 'ai-assistant') {
                return Promise.reject(new Error('No valid plugin candidate to deactivate'));
            }

            if (!window.aiAssistantConfig || !aiAssistantConfig.fileToolsUrl || !aiAssistantConfig.fileToolsToken) {
                return Promise.reject(new Error('File recovery endpoint is not configured'));
            }

            return fetch(aiAssistantConfig.fileToolsUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    token: aiAssistantConfig.fileToolsToken,
                    tool: 'emergency_deactivate_plugin',
                    arguments: {
                        plugin_slug: candidate.plugin_slug,
                        plugin_file: candidate.plugin_file || '',
                        reason: 'Emergency deactivate after plugin failed wpok probe'
                    },
                    conversation_id: this.conversationId || 0
                })
            }).then(function(response) {
                return response.text().then(function(text) {
                    var payload;
                    try {
                        payload = JSON.parse(text);
                    } catch (e) {
                        throw new Error('File recovery endpoint returned non-JSON response');
                    }

                    if (!payload || !payload.success) {
                        var message = payload && payload.data && (payload.data.message || payload.data.error);
                        throw new Error(message || 'Emergency deactivate failed');
                    }

                    return payload.data || {};
                });
            });
        },

        isAbilityToolName: function(toolName) {
            return ['ability', 'list_abilities', 'get_ability', 'execute_ability'].indexOf(toolName) >= 0;
        },

        getClientAbilitiesConfig: function() {
            return (window.aiAssistantConfig && window.aiAssistantConfig.clientAbilities) || {};
        },

        getScriptModuleImporter: function() {
            if (this.scriptModuleImporter !== undefined) {
                return this.scriptModuleImporter;
            }

            try {
                this.scriptModuleImporter = new Function('specifier', 'return import(specifier);');
            } catch (e) {
                this.scriptModuleImporter = null;
            }

            return this.scriptModuleImporter;
        },

        getClientAbilitiesApi: function() {
            var self = this;
            var config = this.getClientAbilitiesConfig();
            if (!config.enabled || this.clientAbilitiesUnavailable) {
                return Promise.resolve(null);
            }

            if (this.clientAbilitiesPromise) {
                return this.clientAbilitiesPromise;
            }

            var importModule = this.getScriptModuleImporter();
            if (!importModule) {
                // WP 6.9 COMPAT: Classic browsers without module import support use the PHP executor.
                this.clientAbilitiesUnavailable = true;
                return Promise.resolve(null);
            }

            this.clientAbilitiesPromise = importModule('@wordpress/core-abilities')
                .then(function(coreAbilities) {
                    if (coreAbilities && typeof coreAbilities.initialize === 'function') {
                        return coreAbilities.initialize();
                    }
                    if (coreAbilities && coreAbilities.ready && typeof coreAbilities.ready.then === 'function') {
                        return coreAbilities.ready;
                    }
                    return null;
                })
                .then(function() {
                    return importModule('@wordpress/abilities');
                })
                .then(function(abilities) {
                    if (
                        !abilities ||
                        typeof abilities.getAbilities !== 'function' ||
                        typeof abilities.getAbility !== 'function' ||
                        typeof abilities.executeAbility !== 'function'
                    ) {
                        throw new Error('Client Abilities API is incomplete');
                    }
                    return abilities;
                })
                .catch(function(error) {
                    // WP 6.9 COMPAT: Missing Core client ability modules fall back to admin-ajax.
                    self.clientAbilitiesUnavailable = true;
                    console.warn('[AI Assistant] Client Abilities API unavailable; using server fallback.', error);
                    return null;
                });

            return this.clientAbilitiesPromise;
        },

        executeAbilityTool: function(toolCall) {
            var self = this;
            var toolName = toolCall.name || toolCall.tool;
            var args = toolCall.arguments || {};
            // WP 6.9 COMPAT: Keep true while the PHP registry can contain abilities
            // that are not present in the client-side registry.
            var fallbackToServer = this.getClientAbilitiesConfig().fallbackToServer !== false;

            return this.getClientAbilitiesApi().then(function(api) {
                if (!api || (self.getNormalizedAbilityAction(toolName, args) !== 'list' && !args.ability)) {
                    // Use PHP when client abilities are unavailable or the ID needs registry-based recovery.
                    return self.executeServerToolAjax(toolCall);
                }

                if (fallbackToServer && self.getNormalizedAbilityAction(toolName, args) === 'list') {
                    // The client registry omits PHP abilities that are not exposed
                    // through REST. Include both registries during discovery.
                    return self.executeServerToolAjax(toolCall).then(function(response) {
                        if (!response.success || !response.result || !Array.isArray(response.result.abilities)) {
                            return response;
                        }
                        var abilities = response.result.abilities.slice();
                        var ids = new Set(abilities.map(function(ability) { return ability.id; }));
                        self.getClientAbilityList(api, args.category || '').abilities.forEach(function(ability) {
                            if (!ids.has(ability.id)) {
                                abilities.push(ability);
                                ids.add(ability.id);
                            }
                        });
                        return self.createClientAbilityToolResult(toolCall, {
                            abilities: abilities,
                            count: abilities.length,
                            filter: args.category || null
                        });
                    });
                }

                return self.executeClientAbilityTool(toolCall, api).catch(function(error) {
                    var input = self.getNormalizedAbilityInput(toolName, args);
                    var emptyObjectInput = input && typeof input === 'object' &&
                        !Array.isArray(input) && Object.keys(input).length === 0;
                    if (fallbackToServer && error && (error.aiAssistantFallbackToServer ||
                        (self.getNormalizedAbilityAction(toolName, args) === 'execute' &&
                            emptyObjectInput && error.code === 'ability_invalid_input'))) {
                        // Missing registry entries also use this fallback. Core's
                        // GET transport drops empty objects; PHP accepts the decoded
                        // empty array as object-like and still validates the schema.
                        return self.executeServerToolAjax(toolCall);
                    }

                    return {
                        id: toolCall.id,
                        name: toolName,
                        input: args,
                        result: {
                            error: self.getErrorMessage(error),
                            code: error && error.code ? error.code : 'client_ability_failed'
                        },
                        success: false
                    };
                });
            });
        },

        executeClientAbilityTool: function(toolCall, api) {
            var toolName = toolCall.name || toolCall.tool;
            var args = toolCall.arguments || {};
            var action = this.getNormalizedAbilityAction(toolName, args);
            var abilityId = this.getNormalizedAbilityId(toolName, args);
            var input = this.getNormalizedAbilityInput(toolName, args);

            if (action === 'list') {
                return Promise.resolve(this.createClientAbilityToolResult(
                    toolCall,
                    this.getClientAbilityList(api, args.category || '')
                ));
            }

            if (!abilityId) {
                return Promise.resolve({
                    id: toolCall.id,
                    name: toolName,
                    input: args,
                    result: { error: 'Ability ID is required', code: 'ability_missing' },
                    success: false
                });
            }

            var ability = api.getAbility(abilityId);
            if (!ability) {
                var missing = new Error('Ability not found in client registry: ' + abilityId);
                missing.code = 'ability_not_found';
                // WP 6.9 COMPAT: Let the caller try the PHP ability executor.
                missing.aiAssistantFallbackToServer = true;
                return Promise.reject(missing);
            }

            if (action === 'get') {
                return Promise.resolve(this.createClientAbilityToolResult(
                    toolCall,
                    this.normalizeClientAbilityDetails(ability)
                ));
            }

            if (action !== 'execute') {
                return Promise.resolve({
                    id: toolCall.id,
                    name: toolName,
                    input: args,
                    result: { error: 'Unknown ability action: ' + action, code: 'unknown_ability_action' },
                    success: false
                });
            }

            var self = this;
            return api.executeAbility(abilityId, input).then(function(result) {
                return self.createClientAbilityToolResult(toolCall, {
                    ability: abilityId,
                    success: true,
                    result: result
                });
            });
        },

        createClientAbilityToolResult: function(toolCall, result) {
            return {
                id: toolCall.id,
                name: toolCall.name || toolCall.tool,
                input: toolCall.arguments || {},
                result: result,
                success: true
            };
        },

        getClientAbilityList: function(api, category) {
            var abilities = api.getAbilities() || [];
            if (!Array.isArray(abilities) && typeof abilities === 'object') {
                abilities = Object.keys(abilities).map(function(key) {
                    return abilities[key];
                });
            }

            abilities = Array.isArray(abilities) ? abilities.filter(Boolean) : [];
            if (category) {
                abilities = this.filterClientAbilitiesByCategory(abilities, category);
            }

            return {
                abilities: abilities.map(this.normalizeClientAbilitySummary.bind(this)),
                count: abilities.length,
                filter: category || null
            };
        },

        filterClientAbilitiesByCategory: function(abilities, category) {
            var exact = abilities.filter(function(ability) {
                return (ability.category || '') === category;
            });
            if (exact.length > 0) {
                return exact;
            }

            var query = String(category || '').toLowerCase();
            var byCategory = abilities.filter(function(ability) {
                var abilityCategory = String(ability.category || '').toLowerCase();
                return abilityCategory &&
                    (abilityCategory.indexOf(query) >= 0 || query.indexOf(abilityCategory) >= 0);
            });
            if (byCategory.length > 0) {
                return byCategory;
            }

            return abilities.filter(function(ability) {
                var id = String(ability.name || ability.id || '').toLowerCase();
                var label = String(ability.label || ability.name || '').toLowerCase();
                return id.indexOf(query) >= 0 || label.indexOf(query) >= 0;
            });
        },

        getClientAbilityAnnotations: function(ability) {
            var meta = ability && ability.meta ? ability.meta : {};
            return meta.annotations || ability.annotations || {};
        },

        normalizeClientAbilitySummary: function(ability) {
            ability = ability || {};
            var annotations = this.getClientAbilityAnnotations(ability);
            var id = ability.name || ability.id || '';
            return {
                id: id,
                description: String(ability.description || '').length > 240
                    ? String(ability.description).substring(0, 240).replace(/\s+\S*$/, '') + '…'
                    : (ability.description || ''),
                category: ability.category || 'uncategorized',
                readonly: !!annotations.readonly,
                destructive: !!annotations.destructive
            };
        },

        normalizeClientAbilityDetails: function(ability) {
            var summary = this.normalizeClientAbilitySummary(ability);
            var annotations = this.getClientAbilityAnnotations(ability);
            return {
                id: summary.id,
                name: ability.label || summary.id,
                description: ability.description || '',
                category: summary.category,
                input_schema: ability.input_schema || {},
                output_schema: ability.output_schema || {},
                annotations: {
                    readonly: !!annotations.readonly,
                    destructive: !!annotations.destructive
                },
                has_schema: !!ability.input_schema,
                instructions: annotations.instructions || ability.instructions || ''
            };
        },

        getNormalizedAbilityAction: function(toolName, args) {
            if (toolName === 'list_abilities') return 'list';
            if (toolName === 'get_ability') return 'get';
            if (toolName === 'execute_ability') return 'execute';
            return args.action || 'list';
        },

        getNormalizedAbilityId: function(toolName, args) {
            return args.ability || '';
        },

        getNormalizedAbilityInput: function(toolName, args) {
            if (toolName === 'execute_ability') {
                return args.arguments || {};
            }
            return args.arguments || {};
        },

        getErrorMessage: function(error) {
            if (!error) return 'Unknown error';
            return error.message || String(error);
        },

        executeServerToolAjax: function(toolCall) {
            var self = this;
            var toolName = toolCall.name || toolCall.tool;

            return new Promise(function(resolve) {
                $.ajax({
                    url: aiAssistantConfig.ajaxUrl,
                    type: 'POST',
                    data: {
                        action: 'ai_assistant_execute_tool',
                        _wpnonce: aiAssistantConfig.nonce,
                        tool: toolName,
                        arguments: JSON.stringify(toolCall.arguments),
                        conversation_id: self.conversationId || 0
                    },
                    success: function(response) {
                        var errorMessage = '';
                        if (!response.success) {
                            errorMessage = response.data?.message || response.data?.error || 'Unknown error';
                            if (!errorMessage && typeof response.data === 'string') {
                                errorMessage = response.data;
                            }
                            if (!errorMessage) {
                                errorMessage = 'Tool execution failed (no error message provided)';
                                console.warn('[AI Assistant] No error message in response:', response);
                            }
                        }

                        resolve({
                            id: toolCall.id,
                            name: toolName,
                            input: toolCall.arguments,
                            result: response.success ? response.data : { error: errorMessage },
                            success: response.success
                        });
                    },
                    error: function(xhr, status, errorThrown) {
                        var errorMessage = 'AJAX error: ';

                        if (xhr.responseJSON && xhr.responseJSON.data) {
                            errorMessage += xhr.responseJSON.data.message || JSON.stringify(xhr.responseJSON.data);
                        } else if (xhr.responseText) {
                            errorMessage += xhr.responseText.substring(0, 500);
                        } else if (errorThrown) {
                            errorMessage += errorThrown;
                        } else {
                            errorMessage += 'status=' + status + ', HTTP ' + xhr.status;
                        }

                        console.error('[AI Assistant] Tool execution failed:', {
                            tool: toolName,
                            status: status,
                            error: errorThrown,
                            httpStatus: xhr.status,
                            responseText: xhr.responseText,
                            responseJSON: xhr.responseJSON
                        });

                        resolve({
                            id: toolCall.id,
                            name: toolName,
                            input: toolCall.arguments,
                            result: { error: errorMessage },
                            success: false
                        });
                    }
                });
            });
        },

        executeSingleTool: function(toolCall, provider) {
            if (this.conversationReadOnly) return Promise.reject(new Error('This conversation is read-only.'));
            var toolName = toolCall.name || toolCall.tool;

            if (this.getReusableToolResult) {
                provider = provider || this.currentProvider || 'openai';
                var reused = this.getReusableToolResult(toolCall, provider);
                if (reused) {
                    if (reused._previousRequestCount >= 2 &&
                        this.lastRepeatContextWarningTurn !== reused._requestTurn) {
                        this.lastRepeatContextWarningTurn = reused._requestTurn;
                        this.addMessage('system', 'The model is repeating the same tool request even after its earlier result was made smaller. Its context window may be too small. Try increasing the context length in your model server or starting a fresh chat.', 'ai-context-size-warning');
                    }
                    return Promise.resolve(reused);
                }
            }

            if (toolName === 'rest_api') {
                return this.executeRestApi(toolCall);
            }

            if (this.isAbilityToolName(toolName)) {
                return this.executeAbilityTool(toolCall);
            }

            if (toolName === 'get_page_snippet') {
                return this.executeGetPageSnippet(toolCall);
            }

            if (toolName === 'summarize_conversation') {
                return this.executeSummarizeConversation(toolCall);
            }

            if (toolName === 'inspect_tool_result') {
                return Promise.resolve(this.executeInspectToolResult(toolCall));
            }

            if (toolName === 'pick_image') {
                return this.executePickImage(toolCall);
            }

            if (toolName === 'suggest_patch_assistant') {
                var runtimeConfig = (typeof aiAssistantConfig !== 'undefined' && aiAssistantConfig) || {};
                var install = runtimeConfig.patchAssistantInstall || {};
                return Promise.resolve({
                    id: toolCall.id,
                    name: toolName,
                    input: toolCall.arguments || {},
                    result: install,
                    success: true
                });
            }

            if (toolName === 'delegate' && this.executeDelegate) {
                return this.executeDelegate(toolCall);
            }

            if (this.canUseFileToolEndpoint(toolName)) {
                return this.executeFileToolEndpoint(toolCall);
            }

            return this.executeServerToolAjax(toolCall);
        },

        isAbilityExecutionToolCall: function(toolCall) {
            var toolName = toolCall.name || toolCall.tool;
            var args = toolCall.arguments || {};
            return (
                (toolName === 'ability' && args.action === 'execute') ||
                toolName === 'execute_ability'
            );
        },

        getToolCallName: function(toolCall) {
            return (toolCall && (toolCall.name || toolCall.tool)) || '';
        },

        getRestApiAutoApprovalPattern: function(args) {
            args = args || {};
            var method = (args.method || 'GET').toUpperCase();
            if (method === 'GET' || method === 'OPTIONS') {
                return '';
            }
            return method + ' ' + (args.path || '/');
        },

        getAutoApprovalKey: function(toolCall) {
            var toolName = this.getToolCallName(toolCall);
            var args = (toolCall && toolCall.arguments) || {};

            if (
                ((toolName === 'ability' && args.action === 'execute') || toolName === 'execute_ability') &&
                args.ability
            ) {
                return 'ability:' + args.ability;
            }

            if (toolName === 'rest_api') {
                var restApiPattern = this.getRestApiAutoApprovalPattern(args);
                if (restApiPattern) {
                    return 'rest_api:' + restApiPattern;
                }
            }

            return '';
        },

        isActionAutoApproved: function(action) {
            var toolName = this.getToolCallName(action);
            var args = (action && action.arguments) || {};
            return this.isAbilityAutoApproved({ name: toolName, arguments: args }) ||
                this.isRestApiAutoApproved({ name: toolName, arguments: args });
        },

        prepareActionsForApproval: function(actions) {
            var self = this;
            var checks = actions.map(function(action) {
                if (!self.isAbilityExecutionToolCall({
                    name: action.tool,
                    arguments: action.arguments
                })) {
                    return Promise.resolve({ action: action });
                }

                var actionArgs = action.arguments || {};
                var abilityId = actionArgs.ability;
                return self.fetchAbilityDetailsForApproval(abilityId, actionArgs).then(function(result) {
                    if (result.success) {
                        action.arguments = actionArgs;
                        action.arguments.ability = result.details.id || abilityId;
                        action.abilityDetails = result.details;
                        if (self.toolCardsState && self.toolCardsState[action.id]) {
                            self.toolCardsState[action.id].abilityDetails = result.details;
                        }
                        return { action: action };
                    }

                    var message = result.message || ('Ability not found: ' + abilityId);
                    self.setToolCardState(action.id, 'error', { message: message });
                    return {
                        deniedResult: {
                            id: action.id,
                            name: action.tool,
                            input: action.arguments,
                            result: {
                                error: message,
                                code: result.code || 'ability_preflight_failed',
                                instruction: 'For execute, supply an exact ability ID in the ability parameter. Use ability:list if you do not know the ID.'
                            },
                            success: false
                        }
                    };
                });
            });

            return Promise.all(checks).then(function(results) {
                var approvalActions = [];
                var deniedResults = [];

                results.forEach(function(result) {
                    if (result.action) {
                        approvalActions.push(result.action);
                    } else if (result.deniedResult) {
                        deniedResults.push(result.deniedResult);
                    }
                });

                return {
                    actions: approvalActions,
                    deniedResults: deniedResults
                };
            });
        },

        fetchAbilityDetailsForApproval: function(abilityId, abilityArguments) {
            return new Promise(function(resolve) {
                if (!abilityId && !abilityArguments) {
                    resolve({
                        success: false,
                        code: 'ability_missing',
                        message: 'Ability ID is required'
                    });
                    return;
                }

                $.ajax({
                    url: aiAssistantConfig.ajaxUrl,
                    type: 'POST',
                    data: {
                        action: 'ai_assistant_get_ability_details',
                        _wpnonce: aiAssistantConfig.nonce,
                        ability: abilityId,
                        ability_arguments: JSON.stringify(abilityArguments || {})
                    },
                    success: function(response) {
                        if (response && response.success) {
                            resolve({
                                success: true,
                                details: response.data || {}
                            });
                            return;
                        }

                        var data = response && response.data;
                        resolve({
                            success: false,
                            code: data && data.code ? data.code : 'ability_preflight_failed',
                            message: data && data.message ? data.message : ('Ability not found: ' + abilityId)
                        });
                    },
                    error: function(xhr) {
                        var data = xhr.responseJSON && xhr.responseJSON.data;
                        var message = data && data.message ? data.message : ('Ability not found: ' + abilityId);
                        resolve({
                            success: false,
                            code: data && data.code ? data.code : 'ability_preflight_failed',
                            message: message
                        });
                    }
                });
            });
        },

        executePickImage: function(toolCall) {
            var self = this;
            var args = toolCall.arguments || {};

            return new Promise(function(resolve) {
                if (!self.renderImagePicker) {
                    resolve({
                        id: toolCall.id,
                        name: 'pick_image',
                        input: args,
                        result: { error: 'Image picker unavailable' },
                        success: false
                    });
                    return;
                }

                self.renderImagePicker(toolCall.id, args, function(selection, success) {
                    resolve({
                        id: toolCall.id,
                        name: 'pick_image',
                        input: args,
                        result: selection,
                        success: success !== false
                    });
                });
            });
        },

        getToolResultCacheLimit: function() {
            var config = typeof aiAssistantConfig !== 'undefined' ? aiAssistantConfig : {};
            var limit = parseInt(config.toolResultCacheLimit, 10);
            return Number.isFinite(limit) && limit > 0 ? limit : 20;
        },

        getReadFileCachePathKey: function(path) {
            return String(path || '').replace(/^\/+|\/+$/g, '');
        },

        getSuccessfulFileMutationPath: function(result) {
            if (!result || result.success === false) {
                return '';
            }

            var toolName = result.name || result.tool || '';
            if (['write_file', 'edit_file', 'delete_file'].indexOf(toolName) < 0) {
                return '';
            }

            var output = result.result || {};
            if (output.error) {
                return '';
            }

            var input = result.input || {};
            var path = this.getReadFileCachePathKey(output.path || input.path || '');
            if (!path) {
                return '';
            }

            if (toolName === 'edit_file') {
                return parseInt(output.edits_applied, 10) > 0 ? path : '';
            }

            if (toolName === 'delete_file') {
                return output.action === 'deleted' ? path : '';
            }

            return (output.action === 'created' || output.action === 'updated') ? path : '';
        },

        getReadFileResultPath: function(result) {
            if (!result || (result.name || result.tool) !== 'read_file') {
                return '';
            }

            var input = result.input || {};
            var output = result.result || {};
            return this.getReadFileCachePathKey(input.path || output.path || '');
        },

        getSuccessfulFileMutationPaths: function(results) {
            var paths = {};

            (results || []).forEach(function(result) {
                var path = this.getSuccessfulFileMutationPath(result);
                if (path) {
                    paths[path] = true;
                }
            }, this);

            return paths;
        },

        invalidateReadFileInspectionCacheForPaths: function(paths) {
            paths = paths || {};
            if (!this.toolResultCache || typeof this.toolResultCache !== 'object') {
                return;
            }

            Object.keys(this.toolResultCache).forEach(function(id) {
                var record = this.toolResultCache[id];
                var input = record && record.input ? record.input : {};
                var output = record && record.result ? record.result : {};
                var path = this.getReadFileCachePathKey(input.path || output.path || '');

                if (record && record.name === 'read_file' && path && paths[path]) {
                    delete this.toolResultCache[id];
                }
            }, this);

            if (Array.isArray(this.toolResultCacheOrder)) {
                this.toolResultCacheOrder = this.toolResultCacheOrder.filter(function(id) {
                    return !!this.toolResultCache[id];
                }, this);
            }
        },

        rememberToolResultForInspection: function(result) {
            if (!result || !result.id) {
                return;
            }

            if (!this.toolResultCache || typeof this.toolResultCache !== 'object') {
                this.toolResultCache = {};
            }
            if (!Array.isArray(this.toolResultCacheOrder)) {
                this.toolResultCacheOrder = [];
            }

            var id = String(result.id);
            this.toolResultCache[id] = {
                id: id,
                name: result.name || result.tool || '',
                input: result.input || {},
                success: result.success !== false,
                result: result.inspectionResult || result.result,
                storedAt: Date.now ? Date.now() : new Date().getTime()
            };

            this.toolResultCacheOrder = this.toolResultCacheOrder.filter(function(existingId) {
                return existingId !== id;
            });
            this.toolResultCacheOrder.push(id);

            var limit = this.getToolResultCacheLimit();
            while (this.toolResultCacheOrder.length > limit) {
                var removedId = this.toolResultCacheOrder.shift();
                delete this.toolResultCache[removedId];
            }
        },

        parseCachedToolResultPath: function(path) {
            path = String(path || '').trim();
            if (!path) {
                return [];
            }

            var normalized = path.replace(/\[(\d+)\]/g, '.$1');
            return normalized.split('.').filter(function(part) {
                return part !== '';
            });
        },

        getCachedToolResultValue: function(value, path) {
            var parts = this.parseCachedToolResultPath(path);
            for (var i = 0; i < parts.length; i++) {
                if (value === null || value === undefined) {
                    return undefined;
                }
                value = value[parts[i]];
            }
            return value;
        },

        resolveCachedToolResultPath: function(record, path) {
            path = String(path || '');

            var candidates = [path];
            if (path.indexOf('result.') === 0) {
                candidates.push(path.substring(7));
            } else if (path && record && record.name === 'ability') {
                candidates.push('result.' + path);
            }

            if (!path && record && record.result && record.result.result !== undefined) {
                candidates.push('result');
            }

            for (var i = 0; i < candidates.length; i++) {
                var candidatePath = candidates[i];
                var value = this.getCachedToolResultValue(record.result, candidatePath);
                if (value !== undefined) {
                    return {
                        value: value,
                        path: candidatePath,
                        requestedPath: path,
                        usedFallback: candidatePath !== path
                    };
                }
            }

            return {
                value: undefined,
                path: path,
                requestedPath: path,
                usedFallback: false
            };
        },

        parseStoredToolResultContent: function(content) {
            if (content === undefined || content === null) {
                return undefined;
            }

            if (typeof content !== 'string') {
                return content;
            }

            try {
                return JSON.parse(content);
            } catch (e) {
                return content;
            }
        },

        findStoredToolResultForInspection: function(toolUseId) {
            var messages = Array.isArray(this.messages) ? this.messages : [];
            var toolCalls = this.collectToolCallsById
                ? this.collectToolCallsById(messages, this.currentProvider || this.getProvider())
                : {};

            for (var i = messages.length - 1; i >= 0; i--) {
                var message = messages[i];
                var content;
                var j;

                if (!message || typeof message !== 'object') {
                    continue;
                }

                if (message.role === 'user' && Array.isArray(message.content)) {
                    content = message.content;
                    for (j = content.length - 1; j >= 0; j--) {
                        if (
                            content[j] &&
                            content[j].type === 'tool_result' &&
                            content[j].tool_use_id === toolUseId
                        ) {
                            return {
                                id: toolUseId,
                                name: (toolCalls[toolUseId] && toolCalls[toolUseId].name) || '',
                                input: (toolCalls[toolUseId] && toolCalls[toolUseId].input) || {},
                                success: content[j].is_error !== true,
                                result: this.parseStoredToolResultContent(content[j].content),
                                storedAt: 0
                            };
                        }
                    }
                }

                if (message.role === 'tool' && message.tool_call_id === toolUseId) {
                    return {
                        id: toolUseId,
                        name: (toolCalls[toolUseId] && toolCalls[toolUseId].name) || '',
                        input: (toolCalls[toolUseId] && toolCalls[toolUseId].input) || {},
                        success: true,
                        result: this.parseStoredToolResultContent(message.content),
                        storedAt: 0
                    };
                }
            }

            return null;
        },

        getCachedToolResultType: function(value) {
            if (value === null) return 'null';
            if (Array.isArray(value)) return 'array';
            return typeof value;
        },

        getUtf8ByteLength: function(value) {
            var text = String(value || '');
            if (typeof TextEncoder !== 'undefined') {
                try {
                    return new TextEncoder().encode(text).length;
                } catch (e) {}
            }

            try {
                return encodeURIComponent(text).replace(/%[0-9A-F]{2}/gi, 'x').length;
            } catch (e) {
                return text.length;
            }
        },

        summarizeCachedToolResultValue: function(value, depth) {
            depth = depth || 0;
            if (value === null || value === undefined || typeof value !== 'object') {
                return value;
            }

            if (depth >= 2) {
                return {
                    type: this.getCachedToolResultType(value),
                    keys: Array.isArray(value) ? undefined : Object.keys(value).slice(0, 20),
                    length: Array.isArray(value) ? value.length : undefined
                };
            }

            if (Array.isArray(value)) {
                return {
                    type: 'array',
                    length: value.length,
                    sample: value.slice(0, 5).map(function(item) {
                        return this.summarizeCachedToolResultValue(item, depth + 1);
                    }, this)
                };
            }

            var summary = {};
            Object.keys(value).slice(0, 40).forEach(function(key) {
                var item = value[key];
                if (typeof item === 'string') {
                    summary[key] = {
                        type: 'string',
                        chars: item.length,
                        bytes: this.getUtf8ByteLength(item),
                        preview: item.length > 500 ? item.substring(0, 500) + '... [truncated]' : item
                    };
                } else if (item && typeof item === 'object') {
                    summary[key] = this.summarizeCachedToolResultValue(item, depth + 1);
                } else {
                    summary[key] = item;
                }
            }, this);

            return summary;
        },

        inspectCachedToolResultString: function(record, args, value) {
            var text = String(value || '');
            var maxLength = parseInt(args.max_length, 10);
            var hasExplicitMaxLength = Number.isFinite(maxLength) && maxLength > 0;
            maxLength = hasExplicitMaxLength ? Math.min(maxLength, 65536) : 12000;
            var offset = parseInt(args.offset, 10);
            offset = Number.isFinite(offset) && offset > 0 ? offset : 0;
            var search = String(args.search || '');
            var path = String(args.path || '');

            if (search) {
                var searchMaxLength = hasExplicitMaxLength ? maxLength : 2500;
                var lines = text.split(/\r\n|\n|\r/);
                var occurrence = parseInt(args.occurrence, 10);
                occurrence = Number.isFinite(occurrence) && occurrence > 0 ? occurrence : 1;
                var beforeLines = parseInt(args.before_lines, 10);
                beforeLines = Number.isFinite(beforeLines) && beforeLines > 0 ? Math.min(beforeLines, 500) : 0;
                var afterLines = parseInt(args.after_lines, 10);
                afterLines = Number.isFinite(afterLines) && afterLines >= 0 ? Math.min(afterLines, 500) : 80;
                var found = 0;
                var matchIndex = -1;
                var hasMoreMatches = false;
                for (var i = 0; i < lines.length; i++) {
                    if (lines[i].indexOf(search) === -1) {
                        continue;
                    }
                    found++;
                    if (found === occurrence) {
                        matchIndex = i;
                    } else if (found > occurrence) {
                        hasMoreMatches = true;
                        break;
                    }
                }

                if (matchIndex === -1) {
                    return {
                        tool_use_id: record.id,
                        tool: record.name,
                        path: path,
                        type: 'string',
                        chars: text.length,
                        search: search,
                        occurrence: occurrence,
                        match_found: false,
                        matches_seen: found,
                        content: '',
                        instruction: 'Search text was not found in the cached tool result path.'
                    };
                }

                var start = Math.max(0, matchIndex - beforeLines);
                var end = Math.min(lines.length - 1, matchIndex + afterLines);
                var content = lines.slice(start, end + 1).join('\n');
                var matchLineLength = matchIndex >= 0 ? lines[matchIndex].length : 0;
                var shouldUseOffsetWindow = lines.length <= 3 || matchLineLength > searchMaxLength || content.length > searchMaxLength;

                if (shouldUseOffsetWindow) {
                    var matchOffset = -1;
                    var searchFrom = 0;
                    for (var matchCount = 0; matchCount < occurrence; matchCount++) {
                        matchOffset = text.indexOf(search, searchFrom);
                        if (matchOffset === -1) {
                            break;
                        }
                        searchFrom = matchOffset + search.length;
                    }

                    var contextBefore = Math.min(1000, Math.floor(searchMaxLength / 4));
                    var contentOffset = Math.max(0, matchOffset - contextBefore);
                    content = text.substring(contentOffset, contentOffset + searchMaxLength);
                    var nextOffset = contentOffset + content.length;
                    var offsetTruncated = nextOffset < text.length;

                    return {
                        tool_use_id: record.id,
                        tool: record.name,
                        path: path,
                        type: 'string',
                        chars: text.length,
                        search: search,
                        occurrence: occurrence,
                        match_found: true,
                        match_offset: matchOffset,
                        content_offset: contentOffset,
                        content_format: 'offset_excerpt',
                        content_note: 'The content field is a character-offset excerpt from a long or single-line cached string. Continue with offset/next_offset rather than rerunning the original tool.',
                        content: content,
                        truncated: offsetTruncated,
                        next_offset: offsetTruncated ? nextOffset : null,
                        matches_seen: found,
                        more_matches_available: hasMoreMatches,
                        next_occurrence: hasMoreMatches ? occurrence + 1 : null,
                        next_inspection: offsetTruncated ? {
                            tool_use_id: record.id,
                            path: path,
                            offset: nextOffset,
                            max_length: searchMaxLength
                        } : (hasMoreMatches ? {
                            tool_use_id: record.id,
                            path: path,
                            search: search,
                            occurrence: occurrence + 1,
                            max_length: searchMaxLength
                        } : null),
                        instruction: offsetTruncated
                            ? 'This cached string is long or mostly one line, so line windows are not useful. Call inspect_tool_result again with the same tool_use_id and path, and set offset to next_offset. Do not rerun the original broad tool call.'
                            : (hasMoreMatches
                                ? 'A later search match is available. Call inspect_tool_result again with the same tool_use_id, path, search, and occurrence=next_occurrence. Do not rerun the original broad tool call.'
                                : 'No later search match was found in this cached result path.')
                    };
                }

                var truncated = content.length > searchMaxLength;
                if (truncated) {
                    content = content.substring(0, searchMaxLength);
                }

                return {
                    tool_use_id: record.id,
                    tool: record.name,
                    path: path,
                    type: 'string',
                    chars: text.length,
                    search: search,
                    occurrence: occurrence,
                    match_found: true,
                    match_line: matchIndex + 1,
                    line_start: start + 1,
                    line_end: end + 1,
                    content_format: 'line_excerpt',
                    content_note: 'The content field is a line excerpt from the cached value and may not be valid standalone JSON.',
                    content: content,
                    truncated: truncated,
                    matches_seen: found,
                    more_matches_available: hasMoreMatches,
                    next_occurrence: hasMoreMatches ? occurrence + 1 : null,
                    next_inspection: hasMoreMatches ? {
                        tool_use_id: record.id,
                        path: path,
                        search: search,
                        occurrence: occurrence + 1,
                        before_lines: beforeLines,
                        after_lines: afterLines,
                        max_length: searchMaxLength
                    } : null,
                    instruction: hasMoreMatches
                        ? 'The content field is a line excerpt and may not be valid standalone JSON. Another search match is available. Call inspect_tool_result again with the same tool_use_id, path, and search, and set occurrence to next_occurrence. Do not rerun the original broad tool call.'
                        : 'The content field is a line excerpt and may not be valid standalone JSON. No later search match was found in this cached result path.'
                };
            }

            offset = Math.min(offset, text.length);
            var chunk = text.substring(offset, offset + maxLength);
            var nextOffset = offset + chunk.length;
            var chunkTruncated = nextOffset < text.length;

            return {
                tool_use_id: record.id,
                tool: record.name,
                path: path,
                type: 'string',
                chars: text.length,
                offset: offset,
                content: chunk,
                truncated: chunkTruncated,
                next_offset: chunkTruncated ? nextOffset : null
            };
        },

        inspectCachedToolResultArray: function(record, args, value, path) {
            var offset = parseInt(args.item_offset, 10);
            if (!Number.isFinite(offset)) {
                offset = parseInt(args.offset, 10);
            }
            offset = Number.isFinite(offset) && offset > 0 ? offset : 0;

            var maxItems = parseInt(args.max_items, 10);
            maxItems = Number.isFinite(maxItems) && maxItems > 0 ? Math.min(maxItems, 100) : 5;
            offset = Math.min(offset, value.length);

            var itemLimits = this.getToolResultCompactLimits
                ? this.getToolResultCompactLimits('aggressive')
                : null;
            var items = value.slice(offset, offset + maxItems).map(function(item) {
                return itemLimits && this.compactProviderValue
                    ? this.compactProviderValue(item, itemLimits, 0)
                    : item;
            }, this);
            var nextOffset = offset + items.length;
            var hasMore = nextOffset < value.length;
            var instruction = hasMore
                ? 'More array items are available. Call inspect_tool_result again with the same tool_use_id and path, and set item_offset to next_item_offset.'
                : undefined;

            return {
                tool_use_id: record.id,
                tool: record.name,
                path: path,
                type: 'array',
                length: value.length,
                item_offset: offset,
                item_count: items.length,
                items: items,
                truncated: hasMore,
                next_item_offset: hasMore ? nextOffset : null,
                instruction: instruction
            };
        },

        inspectCachedToolResultJsonSearch: function(record, args, value, path) {
            var search = String(args.search || '');
            var occurrence = parseInt(args.occurrence, 10);
            occurrence = Number.isFinite(occurrence) && occurrence > 0 ? occurrence : 1;
            var found = 0;
            var hasMoreMatches = false;
            var match = null;
            var itemLimits = this.getToolResultCompactLimits
                ? this.getToolResultCompactLimits('aggressive')
                : null;
            var compactValue = function(item) {
                return itemLimits && this.compactProviderValue
                    ? this.compactProviderValue(item, itemLimits, 0)
                    : item;
            }.bind(this);
            var jsonContains = function(item) {
                try {
                    return JSON.stringify(item, null, 2).indexOf(search) !== -1;
                } catch (e) {
                    return String(item).indexOf(search) !== -1;
                }
            };
            var noteMatch = function(candidate) {
                found++;
                if (found === occurrence) {
                    match = candidate;
                } else if (found > occurrence) {
                    hasMoreMatches = true;
                    return true;
                }
                return false;
            };

            if (Array.isArray(value)) {
                for (var i = 0; i < value.length; i++) {
                    if (!jsonContains(value[i])) {
                        continue;
                    }
                    if (noteMatch({
                        item_index: i,
                        item: compactValue(value[i])
                    })) {
                        break;
                    }
                }
            } else if (value && typeof value === 'object') {
                var keys = Object.keys(value);
                for (var k = 0; k < keys.length; k++) {
                    var key = keys[k];
                    if (!jsonContains(value[key])) {
                        continue;
                    }
                    if (noteMatch({
                        matched_path: path ? path + '.' + key : key,
                        value: compactValue(value[key])
                    })) {
                        break;
                    }
                }
            }

            if (!match) {
                return {
                    tool_use_id: record.id,
                    tool: record.name,
                    path: path,
                    type: this.getCachedToolResultType(value),
                    length: Array.isArray(value) ? value.length : undefined,
                    search: search,
                    occurrence: occurrence,
                    match_found: false,
                    matches_seen: found,
                    instruction: 'Search text was not found in the cached JSON value at this path.'
                };
            }

            return $.extend({
                tool_use_id: record.id,
                tool: record.name,
                path: path,
                type: this.getCachedToolResultType(value),
                length: Array.isArray(value) ? value.length : undefined,
                search: search,
                occurrence: occurrence,
                match_found: true,
                matches_seen: found,
                more_matches_available: hasMoreMatches,
                next_occurrence: hasMoreMatches ? occurrence + 1 : null,
                next_inspection: hasMoreMatches ? {
                    tool_use_id: record.id,
                    path: path,
                    search: search,
                    occurrence: occurrence + 1
                } : null,
                instruction: hasMoreMatches
                    ? 'A later JSON match is available. Call inspect_tool_result again with the same tool_use_id, path, and search, and set occurrence to next_occurrence. Do not rerun the original broad tool call.'
                    : 'No later JSON match was found in this cached result path.'
            }, match);
        },

        inspectCachedToolResultJson: function(record, args, value, path) {
            if (args.search) {
                return this.inspectCachedToolResultJsonSearch(record, args, value, path);
            }
            var nextArgs = $.extend({}, args, { path: path });
            var result = this.inspectCachedToolResultString(
                record,
                nextArgs,
                JSON.stringify(value, null, 2)
            );
            result.type = 'json';
            return result;
        },

        addInspectResultContinuationMetadata: function(result) {
            if (!result || typeof result !== 'object') {
                return result;
            }

            if (result.next_inspection && typeof result.next_inspection === 'object' && !Array.isArray(result.next_inspections)) {
                result.next_inspections = [$.extend({}, result.next_inspection)];
            }

            if (result.truncated && result.next_inspection && !result._truncated) {
                result._truncated = 'This inspect_tool_result response is incomplete. Continue with next_inspection exactly; do not rerun the original broad tool call.';
            }

            return result;
        },

        executeInspectToolResult: function(toolCall) {
            var args = toolCall.arguments || {};
            var toolUseId = String(args.tool_use_id || args.tool_result_id || args.id || '').trim();

            if (!toolUseId) {
                return {
                    id: toolCall.id,
                    name: 'inspect_tool_result',
                    input: args,
                    result: { error: 'tool_use_id is required' },
                    success: false
                };
            }

            var record = this.toolResultCache && this.toolResultCache[toolUseId];
            if (!record && this.findStoredToolResultForInspection) {
                record = this.findStoredToolResultForInspection(toolUseId);
            }
            if (!record) {
                return {
                    id: toolCall.id,
                    name: 'inspect_tool_result',
                    input: args,
                    result: {
                        error: 'Cached tool result is no longer available',
                        tool_use_id: toolUseId,
                        available_tool_use_ids: Array.isArray(this.toolResultCacheOrder) ? this.toolResultCacheOrder.slice(-10) : []
                    },
                    success: false
                };
            }

            var path = String(args.path || '');
            var resolved = this.resolveCachedToolResultPath
                ? this.resolveCachedToolResultPath(record, path)
                : {
                    value: this.getCachedToolResultValue(record.result, path),
                    path: path,
                    requestedPath: path,
                    usedFallback: false
                };
            var value = resolved.value;
            if (value === undefined) {
                return {
                    id: toolCall.id,
                    name: 'inspect_tool_result',
                    input: args,
                    result: {
                        error: 'Path not found in cached tool result',
                        tool_use_id: toolUseId,
                        path: path,
                        available: this.summarizeCachedToolResultValue(record.result, 0),
                        instruction: 'Use one of the available keys as the path. Object-like ability results are usually exposed at the top level; scalar or list ability results are under result.'
                    },
                    success: false
                };
            }

            var result;

            if (typeof value === 'string') {
                result = this.inspectCachedToolResultString(record, args, value);
            } else if (args.search || args.offset !== undefined) {
                result = this.inspectCachedToolResultJson(record, args, value, resolved.path);
            } else if (Array.isArray(value)) {
                result = this.inspectCachedToolResultArray(record, args, value, resolved.path);
            } else {
                result = {
                    tool_use_id: record.id,
                    tool: record.name,
                    path: resolved.path,
                    requested_path: resolved.usedFallback ? resolved.requestedPath : undefined,
                    path_corrected: resolved.usedFallback ? true : undefined,
                    type: this.getCachedToolResultType(value),
                    value: this.summarizeCachedToolResultValue(value, 0)
                };
            }

            if (resolved.usedFallback && result && typeof result === 'object') {
                result.path = resolved.path;
                result.requested_path = resolved.requestedPath;
                result.path_corrected = true;
            }

            result = this.addInspectResultContinuationMetadata(result);

            return {
                id: toolCall.id,
                name: 'inspect_tool_result',
                input: args,
                result: result,
                success: true
            };
        },

        canUseFileToolEndpoint: function(toolName) {
            var config = typeof aiAssistantConfig !== 'undefined' ? aiAssistantConfig : {};
            var fileTools = Array.isArray(config.fileEndpointTools) ? config.fileEndpointTools : [];
            var enabledTools = Array.isArray(config.enabledTools) ? config.enabledTools : [];

            return !!(
                config &&
                config.fileToolsUrl &&
                config.fileToolsToken &&
                fileTools.indexOf(toolName) >= 0 &&
                enabledTools.indexOf(toolName) >= 0
            );
        },

        executeFileToolEndpoint: function(toolCall) {
            var self = this;
            var toolName = toolCall.name || toolCall.tool;
            var args = toolCall.arguments || {};
            var mutatingFileTools = ['write_file', 'edit_file', 'delete_file'];
            var enabledTools = (
                typeof aiAssistantConfig !== 'undefined' &&
                Array.isArray(aiAssistantConfig.enabledTools)
            ) ? aiAssistantConfig.enabledTools : [];

            if (enabledTools.indexOf(toolName) < 0) {
                return Promise.resolve({
                    id: toolCall.id,
                    name: toolName,
                    input: args,
                    result: {
                        error: 'File tool is disabled: ' + toolName,
                        instruction: 'Ask the user to enable this tool in AI Assistant > Settings > Tool Permissions before trying again.'
                    },
                    success: false
                });
            }

            return fetch(aiAssistantConfig.fileToolsUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    token: aiAssistantConfig.fileToolsToken,
                    tool: toolName,
                    arguments: args,
                    conversation_id: this.conversationId || 0
                })
            }).then(function(response) {
                return response.text().then(function(text) {
                    var payload = null;
                    try {
                        payload = JSON.parse(text);
                    } catch (e) {
                        return {
                            id: toolCall.id,
                            name: toolName,
                            input: args,
                            result: {
                                error: 'File tool endpoint failed: HTTP ' + response.status + ' non-JSON response: ' + text.substring(0, 500)
                            },
                            success: false
                        };
                    }

                    if (payload && payload.success) {
                        var result = payload.data || {};
                        if (result && typeof result === 'object') {
                            result.transport = 'direct_file_endpoint';
                        }
                        if (mutatingFileTools.indexOf(toolName) >= 0 && self.checkWordPressRecovery) {
                            self.checkWordPressRecovery();
                        }
                        return {
                            id: toolCall.id,
                            name: toolName,
                            input: args,
                            result: result,
                            success: true
                        };
                    }

                    var message = payload && payload.data && (payload.data.message || payload.data.error);
                    if (!message) {
                        message = 'HTTP ' + response.status;
                    }

                    return {
                        id: toolCall.id,
                        name: toolName,
                        input: args,
                        result: {
                            error: 'File tool endpoint failed: ' + message
                        },
                        success: false
                    };
                });
            }).catch(function(error) {
                return {
                    id: toolCall.id,
                    name: toolName,
                    input: args,
                    result: {
                        error: 'File tool endpoint failed: ' + error.message
                    },
                    success: false
                };
            });
        },

        maybePreflightStreamingFileMutation: function(toolId, toolName, partialInput) {
            if (['write_file', 'edit_file', 'delete_file'].indexOf(toolName) < 0) {
                return;
            }
            if (!partialInput || typeof this.extractPartialJsonString !== 'function') {
                return;
            }

            var path = this.extractPartialJsonString(partialInput, 'path');
            if (!path) {
                return;
            }

            this.streamingFilePreflights = this.streamingFilePreflights || {};
            var key = toolId + ':' + toolName + ':' + path;
            if (this.streamingFilePreflights[key]) {
                return;
            }
            this.streamingFilePreflights[key] = true;

            if (!this.canUseFileToolEndpoint(toolName)) {
                return;
            }

            this.preflightStreamingFileMutation(toolId, toolName, path);
        },

        preflightStreamingFileMutation: function(toolId, toolName, path) {
            var self = this;
            fetch(aiAssistantConfig.fileToolsUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    token: aiAssistantConfig.fileToolsToken,
                    action: 'preflight_file_mutation',
                    target_tool: toolName,
                    path: path,
                    conversation_id: this.conversationId || 0
                })
            }).then(function(response) {
                return response.json();
            }).then(function(payload) {
                if (!payload || !payload.success || !payload.data) {
                    return;
                }

                var status = payload.data;
                if (status.allowed || self.streamingFilePreflightDenied) {
                    return;
                }

                self.streamingFilePreflightDenied = {
                    id: toolId,
                    name: toolName,
                    path: path,
                    status: status,
                    reason: status.reason || ''
                };

                var message = (status.reason || 'File mutation is not writable.') + ' ' + path +
                    (status.permissions ? ' permissions=' + status.permissions : '') +
                    (status.owner !== null && status.owner !== undefined ? ' owner=' + status.owner : '') +
                    (status.group !== null && status.group !== undefined ? ' group=' + status.group : '');

                self.setToolCardState(toolId, 'error', { message: message });
                if (self.addMessage) {
                    self.addMessage('error', 'Stopped file write before content finished streaming: ' + message);
                }
                if (self.abortController) {
                    self.abortController.abort();
                }
            }).catch(function() {
                // Preflight is opportunistic. The normal file tool execution still enforces writeability.
            });
        },

        executeGetPageSnippet: function(toolCall) {
            var args = toolCall.arguments || {};
            var selector = args.selector || 'body';
            var requestedLength = Number(args.max_length);
            var maxLength = Number.isFinite(requestedLength) && requestedLength > 0 ? Math.max(1, Math.floor(requestedLength)) : 5000;
            var requestedElements = Number(args.max_elements);
            var maxElements = Number.isFinite(requestedElements) && requestedElements >= 1 ? Math.floor(requestedElements) : Infinity;
            var onlyText = args.only_text === true;
            // Body state classes (e.g. ai-assistant-sidebar-open) describe the page,
            // not assistant content. Only exclude actual assistant containers.
            var assistantSelector = '[id^="ai-assistant"]:not(html):not(body), #ai-conversation-modal, .ai-assistant-page, .ai-assistant-chat-container, .ai-assistant-standalone-wrap';
            var self = this;

            return new Promise(function(resolve) {
                try {
                    var elements = Array.from(document.querySelectorAll(selector)).filter(function(el) {
                        if (el.closest(assistantSelector)) return false;
                        // Filter before indexing so index 0 is the first visible match.
                        // A hidden ancestor can hide a row whose own display is table-row.
                        for (var node = el; node; node = node.parentElement) {
                            var style = window.getComputedStyle(node);
                            if (node.hidden || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
                                return false;
                            }
                        }
                        return true;
                    });
                    if (!elements.length) {
                        resolve({ id: toolCall.id, name: toolCall.name || toolCall.tool || 'get_page_snippet', input: args,
                            result: { error: 'No elements found matching selector: ' + selector,
                                selector: selector, url: window.location.href }, success: false });
                        return;
                    }

                    var results = elements.map(function(el, index) {
                        var clone = el.cloneNode(true);
                        // Match live nodes to the clone before removing assistant UI and hidden content.
                        var originals = [el].concat(Array.from(el.querySelectorAll('*')));
                        var copies = [clone].concat(Array.from(clone.querySelectorAll('*')));
                        var rootHidden = false;
                        originals.forEach(function(node, i) {
                            var style = window.getComputedStyle(node);
                            if (node.hidden || style.display === 'none' || style.visibility === 'hidden' ||
                                node.matches(assistantSelector + ', script, style, template')) {
                                copies[i].remove();
                                if (i === 0) { rootHidden = true; clone.textContent = ''; }
                            }
                        });
                        if (onlyText) {
                            var links = Array.from(clone.querySelectorAll('a[href]'));
                            if (!rootHidden && clone.matches('a[href]')) links.unshift(clone);
                            links.forEach(function(link) {
                                var href = link.getAttribute('href');
                                if (href && href.charAt(0) !== '#') link.appendChild(document.createTextNode(' (' + href + ')'));
                            });
                            if (clone.matches('input, textarea, select') && !rootHidden) {
                                clone.textContent = el.type === 'password' || el.type === 'hidden' ? '' : el.value || '';
                            }
                            clone.querySelectorAll('input, textarea, select').forEach(function(control) {
                                if (control.type === 'password' || control.type === 'hidden') {
                                    control.remove();
                                    return;
                                }
                                var original = originals[copies.indexOf(control)];
                                control.replaceWith(document.createTextNode(' ' + (original ? original.value || '' : '') + ' '));
                            });
                            clone.querySelectorAll('p, div, tr, td, th, li, br, h1, h2, h3, h4, section, article').forEach(function(node) {
                                node.appendChild(document.createTextNode('\n'));
                            });
                        }
                        var value = onlyText ? clone.textContent.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim() : clone.outerHTML;
                        var item = { index: index, tagName: el.tagName.toLowerCase(), id: el.id || null, className: el.className || null };
                        item[onlyText ? 'text' : 'html'] = value;
                        return item;
                    });
                    var full = { selector: selector, url: window.location.href, title: document.title,
                        matchCount: elements.length, elements: results };
                    var limits = self.getToolResultCompactLimits ? self.getToolResultCompactLimits() : null;
                    // Reserve space for JSON escaping and metadata, rather than returning a preview
                    // that the provider's generic string compactor immediately cuts again.
                    var envelopeLength = JSON.stringify(Object.assign({}, full, { elements: [] })).length;
                    var budget = limits ? Math.max(0, limits.maxResultChars - envelopeLength - 300) : maxLength * 3;
                    var field = onlyText ? 'text' : 'html';
                    var previews = [];
                    results.slice(0, maxElements).forEach(function(item, index) {
                        if (budget <= 0) return;
                        var value = item[field];
                        var buildPreview = function(allowance) {
                            var preview = Object.assign({}, item);
                            preview[field] = value.substring(0, allowance);
                            preview.original_length = value.length;
                            preview.returned_length = preview[field].length;
                            preview.truncated = value.length > allowance;
                            if (preview.truncated) {
                                preview.truncation_reason = allowance < maxLength ? 'provider_budget' : 'max_length';
                                preview.inspect_tool_result = { tool_use_id: toolCall.id, path: 'elements[' + index + '].' + field,
                                    offset: allowance, max_length: Math.min(maxLength, 1000) };
                            }
                            return preview;
                        };
                        var low = 0;
                        var high = Math.min(value.length, maxLength, limits ? limits.maxStringChars : maxLength);
                        var preview = null;
                        // Measure escaped JSON as well as raw text, including retrieval metadata.
                        while (low <= high) {
                            var allowance = Math.floor((low + high) / 2);
                            var candidate = buildPreview(allowance);
                            if (JSON.stringify(candidate).length + 1 <= budget) {
                                preview = candidate;
                                low = allowance + 1;
                            } else {
                                high = allowance - 1;
                            }
                        }
                        if (!preview) { budget = 0; return; }
                        budget -= JSON.stringify(preview).length + 1;
                        previews.push(preview);
                    });
                    var result = Object.assign({}, full, { elements: previews, returned_count: previews.length });
                    if (previews.some(function(item) { return item.truncated; }) || previews.length < results.length) {
                        result._truncated = true;
                    }
                    if (previews.length < results.length) {
                        result._omitted_items = results.length - previews.length;
                        result.inspect_tool_result = { tool_use_id: toolCall.id, path: 'elements', item_offset: previews.length, max_items: 1 };
                    }
                    resolve({ id: toolCall.id, name: toolCall.name || toolCall.tool || 'get_page_snippet', input: args,
                        result: result, inspectionResult: full, success: true });
                } catch (e) {
                    resolve({ id: toolCall.id, name: toolCall.name || toolCall.tool || 'get_page_snippet', input: args,
                        result: { error: 'Invalid selector or error: ' + e.message, selector: selector }, success: false });
                }
            });
        },

        executeRestApi: function(toolCall) {
            var self = this;
            var args = toolCall.arguments || {};
            var method = (args.method || 'GET').toUpperCase();
            var path = args.path || '/';

            var params = args.params || null;
            var body = args.body || null;

            var baseUrl = (aiAssistantConfig.restApiUrl || '').replace(/\/$/, '');
            var url = baseUrl + path;
            if (params && Object.keys(params).length > 0) {
                url += '?' + new URLSearchParams(params).toString();
            }

            var fetchOptions = {
                method: method,
                headers: {
                    'Content-Type': 'application/json',
                    'X-WP-Nonce': aiAssistantConfig.restApiNonce
                }
            };

            if (body && method !== 'GET' && method !== 'HEAD') {
                fetchOptions.body = JSON.stringify(body);
            }

            return fetch(url, fetchOptions).then(function(response) {
                var status = response.status;
                return response.json().then(function(data) {
                    if (!response.ok) {
                        return {
                            id: toolCall.id,
                            name: 'rest_api',
                            input: args,
                            result: { error: data.message || 'Request failed', status: status, data: data },
                            success: false
                        };
                    }

                    // Simplify root discovery response — full route definitions are too large
                    if ((method === 'GET' || method === 'OPTIONS') && path === '/') {
                        data = {
                            namespaces: data.namespaces || [],
                            routes: Object.keys(data.routes || {})
                        };
                    } else {
                        data = self.enrichRestApiResult(data, method, path);
                    }

                    return {
                        id: toolCall.id,
                        name: 'rest_api',
                        input: args,
                        result: data,
                        success: true
                    };
                });
            }).catch(function(error) {
                return {
                    id: toolCall.id,
                    name: 'rest_api',
                    input: args,
                    result: { error: error.message },
                    success: false
                };
            });
        },

        enrichRestApiResult: function(data, method, path) {
            if (!data || typeof data !== 'object' || Array.isArray(data)) {
                return data;
            }

            var upperMethod = (method || 'GET').toUpperCase();
            if (['POST', 'PUT', 'PATCH'].indexOf(upperMethod) < 0 || !data.id) {
                return data;
            }

            var routeMatch = String(path || '').match(/^\/wp\/v2\/(posts|pages|media)(?:\/\d+)?(?:\/.*)?$/);
            if (!routeMatch) {
                return data;
            }

            var config = typeof aiAssistantConfig !== 'undefined' ? aiAssistantConfig : {};
            var adminBase = (config.adminUrl || '').replace(/\/$/, '');
            if (!adminBase && config.ajaxUrl) {
                adminBase = String(config.ajaxUrl).replace(/\/admin-ajax\.php(?:\?.*)?$/, '');
            }

            if (adminBase && !data.edit_url) {
                data.edit_url = adminBase + '/post.php?post=' + encodeURIComponent(data.id) + '&action=edit';
            }

            if (data.link && !data.view_url) {
                data.view_url = data.link;
            }

            return data;
        },

        executeSummarizeConversation: function(toolCall) {
            var self = this;
            var args = toolCall.arguments || {};
            var targetConversationId = args.conversation_id || this.conversationId;

            return new Promise(function(resolve) {
                if (!targetConversationId || targetConversationId <= 0) {
                    resolve({
                        id: toolCall.id,
                        name: 'summarize_conversation',
                        input: args,
                        result: { error: 'No conversation to summarize. Save the conversation first.' },
                        success: false
                    });
                    return;
                }

                $.ajax({
                    url: aiAssistantConfig.ajaxUrl,
                    type: 'POST',
                    data: {
                        action: 'ai_assistant_get_conversation_for_summary',
                        _wpnonce: aiAssistantConfig.nonce,
                        conversation_id: targetConversationId
                    },
                    success: function(response) {
                        if (!response.success) {
                            resolve({
                                id: toolCall.id,
                                name: 'summarize_conversation',
                                input: args,
                                result: { error: response.data?.message || 'Failed to load conversation' },
                                success: false
                            });
                            return;
                        }

                        var convData = response.data;

                        if (convData.existing_summary) {
                            resolve({
                                id: toolCall.id,
                                name: 'summarize_conversation',
                                input: args,
                                result: {
                                    conversation_id: targetConversationId,
                                    title: convData.title,
                                    summary: convData.existing_summary,
                                    message: 'Existing summary retrieved'
                                },
                                success: true
                            });
                            return;
                        }

                        self.generateConversationSummary(convData).then(function(summary) {
                            $.ajax({
                                url: aiAssistantConfig.ajaxUrl,
                                type: 'POST',
                                data: {
                                    action: 'ai_assistant_save_summary',
                                    _wpnonce: aiAssistantConfig.nonce,
                                    conversation_id: targetConversationId,
                                    summary: summary
                                },
                                success: function() {
                                    resolve({
                                        id: toolCall.id,
                                        name: 'summarize_conversation',
                                        input: args,
                                        result: {
                                            conversation_id: targetConversationId,
                                            title: convData.title,
                                            summary: summary,
                                            message: 'Summary generated and saved'
                                        },
                                        success: true
                                    });
                                },
                                error: function() {
                                    resolve({
                                        id: toolCall.id,
                                        name: 'summarize_conversation',
                                        input: args,
                                        result: {
                                            conversation_id: targetConversationId,
                                            summary: summary,
                                            message: 'Summary generated but failed to save'
                                        },
                                        success: true
                                    });
                                }
                            });
                        }).catch(function(error) {
                            resolve({
                                id: toolCall.id,
                                name: 'summarize_conversation',
                                input: args,
                                result: { error: 'Failed to generate summary: ' + error.message },
                                success: false
                            });
                        });
                    },
                    error: function() {
                        resolve({
                            id: toolCall.id,
                            name: 'summarize_conversation',
                            input: args,
                            result: { error: 'Failed to load conversation data' },
                            success: false
                        });
                    }
                });
            });
        },

        isAbilityAutoApproved: function(toolCall) {
            var args = toolCall.arguments || {};
            if (toolCall.name === 'ability' && args.action !== 'execute') return false;
            if (toolCall.name !== 'ability' && toolCall.name !== 'execute_ability') return false;
            if (!args.ability) return false;
            if (this.isAbilityReadonly(toolCall)) return true;
            var autoApproved = (window.aiAssistantConfig && window.aiAssistantConfig.autoApprovedAbilities) || [];
            if (autoApproved === '*') return true;
            if (!Array.isArray(autoApproved)) return false;
            return autoApproved.indexOf(args.ability) >= 0;
        },

        isAbilityReadonly: function(toolCall) {
            var args = toolCall.arguments || {};
            if (toolCall.name === 'ability' && args.action !== 'execute') return false;
            if (toolCall.name !== 'ability' && toolCall.name !== 'execute_ability') return false;
            if (!args.ability) return false;
            var enabled = (window.aiAssistantConfig && window.aiAssistantConfig.enabledTools) || [];
            if (enabled.indexOf('execute_ability') < 0) return false;
            var readonly = (window.aiAssistantConfig && window.aiAssistantConfig.readonlyAbilities) || [];
            return readonly.indexOf(args.ability) >= 0;
        },

        saveAutoApprovedAbility: function(abilityId) {
            var autoApproved = (window.aiAssistantConfig && window.aiAssistantConfig.autoApprovedAbilities) || [];
            if (autoApproved === '*') return;
            if (!Array.isArray(autoApproved)) autoApproved = [];
            if (autoApproved.indexOf(abilityId) < 0) {
                autoApproved.push(abilityId);
                window.aiAssistantConfig.autoApprovedAbilities = autoApproved;
            }
            $.post(aiAssistantConfig.ajaxUrl, {
                action: 'ai_assistant_toggle_auto_approve_ability',
                _wpnonce: aiAssistantConfig.nonce,
                ability: abilityId,
                approved: 1
            });
        },

        isRestApiAutoApproved: function(toolCall) {
            if (toolCall.name !== 'rest_api') return false;
            var args = toolCall.arguments || {};
            var method = (args.method || 'GET').toUpperCase();
            if (method === 'GET' || method === 'OPTIONS') return true;
            var pattern = this.getRestApiAutoApprovalPattern(args);
            var autoApproved = (window.aiAssistantConfig && window.aiAssistantConfig.autoApprovedRestApis) || [];
            return autoApproved.indexOf(pattern) >= 0;
        },

        saveAutoApprovedRestApi: function(pattern) {
            var autoApproved = (window.aiAssistantConfig && window.aiAssistantConfig.autoApprovedRestApis) || [];
            if (autoApproved.indexOf(pattern) < 0) {
                autoApproved.push(pattern);
                window.aiAssistantConfig.autoApprovedRestApis = autoApproved;
            }
            $.post(aiAssistantConfig.ajaxUrl, {
                action: 'ai_assistant_toggle_auto_approve_rest_api',
                _wpnonce: aiAssistantConfig.nonce,
                pattern: pattern,
                approved: 1
            });
        },

        // Accumulate tool results until all tools are resolved
        pendingToolResults: [],
        currentProvider: null,
        streamComplete: false,
        executingToolCount: 0,
        pendingToolChecks: 0,
        processedToolIds: {},

        // Process a single tool immediately when it finishes streaming
        processToolCallImmediate: function(toolId, toolName, toolArgs, provider) {
            var self = this;
            var destructiveTools = this.getDestructiveTools();

            toolArgs = this.normalizeToolArguments(toolName, toolArgs || {});

            this.currentProvider = provider;
            this.processedToolIds[toolId] = true;

            // Update card description
            this.updateToolCardDescription(toolId, toolName, toolArgs);

            if (toolName === 'pick_image') {
                if (this.pickImageToolCallInCurrentResponse && this.pickImageToolCallInCurrentResponse !== toolId) {
                    var pickImageResult = this.getMultiplePickImageToolResult(toolId, toolArgs);
                    this.setToolCardState(toolId, 'error', { message: pickImageResult.result.error });
                    this.pendingToolResults.push(pickImageResult);
                    this.checkAllToolsResolved();
                    return;
                }
                this.pickImageToolCallInCurrentResponse = toolId;
            }

            // Determine if needs confirmation
            var needsConfirm = !this.autoApproveMode && !this.yoloMode && destructiveTools.indexOf(toolName) >= 0 &&
                 !(toolName === 'ability' && toolArgs && toolArgs.action !== 'execute') &&
                 !this.isAbilityAutoApproved({ name: toolName, arguments: toolArgs }) &&
                 !this.isRestApiAutoApproved({ name: toolName, arguments: toolArgs });

            if (needsConfirm) {
                var action = {
                    id: toolId,
                    tool: toolName,
                    arguments: toolArgs,
                    description: this.getActionDescription(toolName, toolArgs),
                    provider: provider
                };

                if (this.isAbilityExecutionToolCall({ name: toolName, arguments: toolArgs })) {
                    this.setToolCardState(toolId, 'checking');
                    this.pendingToolChecks++;
                    this.prepareActionsForApproval([action]).then(function(preflight) {
                        self.pendingToolChecks = Math.max(0, (self.pendingToolChecks || 0) - 1);
                        if (preflight.deniedResults.length > 0) {
                            self.pendingToolResults = self.pendingToolResults.concat(preflight.deniedResults);
                            self.checkAllToolsResolved();
                            return;
                        }

                        if (preflight.actions.length === 0) {
                            self.setLoading(false);
                            self.checkAllToolsResolved();
                            return;
                        }

                        var approvedAction = preflight.actions[0];
                        if (self.isActionAutoApproved(approvedAction)) {
                            self.executeApprovedActions([approvedAction], provider);
                            return;
                        }

                        self.setToolCardState(toolId, 'pending');
                        self.pendingActions.push(approvedAction);
                        if (self.pendingActions.length > 1) {
                            self.showPendingActionsHeader();
                        }
                        self.showToolApprovalModal();
                        self.setLoading(false);
                    }).catch(function(error) {
                        self.pendingToolChecks = Math.max(0, (self.pendingToolChecks || 0) - 1);
                        self.setToolCardState(toolId, 'error', { message: error.message || 'Ability check failed' });
                        self.pendingToolResults.push({
                            id: toolId,
                            name: toolName,
                            input: toolArgs,
                            result: {
                                error: error.message || 'Ability check failed',
                                code: 'ability_preflight_failed'
                            },
                            success: false
                        });
                        self.checkAllToolsResolved();
                    });
                    return;
                }

                this.setToolCardState(toolId, 'pending');
                this.pendingActions.push(action);
                if (this.pendingActions.length > 1) {
                    this.showPendingActionsHeader();
                }
                this.showToolApprovalModal();
                this.setLoading(false);
            } else {
                this.setToolCardState(toolId, 'executing');
                this.executingToolCount++;
                this.executeSingleTool({ id: toolId, name: toolName, arguments: toolArgs }, provider).then(function(result) {
                    return self.verifyPluginFileMutationResults([result]);
                }).then(function(results) {
                    var result = results[0];
                    self.executingToolCount--;
                    if (result.success) {
                        var successOptions = result.name === 'navigate'
                            ? { message: 'Suggestion shown' }
                            : { output: self.getResolvedToolResultForProviderDisplay(result, provider) };
                        self.setToolCardState(result.id, 'completed', successOptions);
                    } else {
                        self.setToolCardState(result.id, 'error', { message: result.result?.error || 'Failed', output: result.result });
                    }
                    self.pendingToolResults.push(result);
                    self.checkAllToolsResolved();
                }).catch(function(error) {
                    self.executingToolCount--;
                    self.setToolCardState(toolId, 'error', { message: error.message || 'Tool failed' });
                    self.pendingToolResults.push({
                        id: toolId,
                        name: toolName,
                        input: toolArgs,
                        result: { error: error.message || 'Tool failed' },
                        success: false
                    });
                    self.checkAllToolsResolved();
                });
            }
        },

        checkAllToolsResolved: function() {
            if (!this.streamComplete) return;
            if ((this.pendingToolChecks || 0) > 0) return;
            if (this.executingToolCount > 0) return;
            if (this.pendingActions.length > 0) return;

            // All tools resolved, send results to LLM
            this.handleToolResults([], this.currentProvider);
        },

        getNavigationSuggestionContent: function(result) {
            var text = result && (result.link_text || result.label);
            text = String(text || 'Open this page');
            text = text
                .replace(/[\r\n\t]+/g, ' ')
                .replace(/[\[\]\(\)]+/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();
            if (text.length > 80) {
                text = text.substring(0, 77).trim() + '...';
            }

            var markdownUrl = String((result && result.url) || '').replace(/\)/g, '%29');
            return 'You can open [' + (text || 'Open this page') + '](' + markdownUrl + ').';
        },

        getConfiguredToolRoundLimit: function(name, fallback) {
            var limits = (typeof aiAssistantConfig !== 'undefined' && aiAssistantConfig.toolRoundLimits) || {};
            var value = limits[name];
            var parsed = parseInt(value, 10);
            return parsed > 0 ? parsed : fallback;
        },

        isCodingToolRound: function(results) {
            var codingTools = [
                'read_file',
                'write_file',
                'edit_file',
                'delete_file',
                'find',
                'list_directory',
                'search_files',
                'search_content'
            ];

            return (results || []).some(function(result) {
                var toolName = result && (result.name || result.tool);
                if (codingTools.indexOf(toolName) >= 0) {
                    return true;
                }

                var input = result && result.input;
                var ability = input && (input.ability || (input.arguments && input.arguments.ability));
                return (toolName === 'ability' || toolName === 'execute_ability') && ability === 'ai/create-wp-app';
            });
        },

        getMaxToolCallRounds: function() {
            if (this.usesCodingToolWorkflow) {
                return this.getConfiguredToolRoundLimit('coding', 50);
            }

            return this.getConfiguredToolRoundLimit('default', 25);
        },

        getMaxConsecutiveFailedToolRounds: function() {
            return this.getConfiguredToolRoundLimit('consecutiveFailures', 3);
        },

        updateToolRoundProgress: function(results) {
            if (this.isCodingToolRound(results)) {
                this.usesCodingToolWorkflow = true;
            }

            var hasSuccess = (results || []).some(function(result) {
                return !!(result && result.success);
            });

            if (hasSuccess) {
                this.consecutiveFailedToolRounds = 0;
            } else if ((results || []).length > 0) {
                this.consecutiveFailedToolRounds = (this.consecutiveFailedToolRounds || 0) + 1;
            }
        },

        buildToolRoundLimitMessage: function(reason, limit) {
            if (reason === 'failed_rounds') {
                return 'Tool execution has failed for ' + limit + ' consecutive rounds. Stop calling tools and explain what is blocking completion, what changed successfully, and what remains to be done.';
            }

            return 'You have reached the current tool call round limit of ' + limit + ' rounds. Stop calling tools and explain what you accomplished, what remains to be done, and any blockers or failed tool results.';
        },

        stringifyResolvedToolResultForProvider: function(result, provider) {
            var value = result && result._reusedToolResult ? result.result : this.compactRepeatedToolResult
                ? this.compactRepeatedToolResult(result, provider)
                : (result ? result.result : null);
            if (this.stringifyToolResultForProvider) {
                return this.stringifyToolResultForProvider(
                    value,
                    provider,
                    undefined,
                    { toolUseId: result && result.id }
                );
            }

            if (this.safeJsonStringify) {
                return this.safeJsonStringify(value);
            }

            return JSON.stringify(value);
        },

        getResolvedToolResultForProviderDisplay: function(result, provider) {
            if (result && (result.name || result.tool) === 'inspect_tool_result') {
                return result.result;
            }

            var content = this.stringifyResolvedToolResultForProvider(result, provider);
            try {
                return JSON.parse(content);
            } catch (e) {
                return content;
            }
        },

        maybeStopForToolRoundLimit: function(results) {
            this.updateToolRoundProgress(results);
            this.toolCallRounds++;

            var failedLimit = this.getMaxConsecutiveFailedToolRounds();
            if (failedLimit > 0 && (this.consecutiveFailedToolRounds || 0) >= failedLimit) {
                this.toolCallRounds = 0;
                this.consecutiveFailedToolRounds = 0;
                this.usesCodingToolWorkflow = false;
                this.messages.push(this.createStoredMessage('user', this.buildToolRoundLimitMessage('failed_rounds', failedLimit)));
                return true;
            }

            var roundLimit = this.getMaxToolCallRounds();
            if (this.toolCallRounds >= roundLimit) {
                this.toolCallRounds = 0;
                this.consecutiveFailedToolRounds = 0;
                this.usesCodingToolWorkflow = false;
                this.messages.push(this.createStoredMessage('user', this.buildToolRoundLimitMessage('rounds', roundLimit)));
                return true;
            }

            return false;
        },

        handleToolResults: function(results, provider) {
            var self = this;

            // Store provider for when we finally call the LLM
            this.currentProvider = provider;

            // Accumulate results
            this.pendingToolResults = this.pendingToolResults.concat(results);

            this.deduplicateFileReads(results);

            // Wait for stream to complete (assistant message must be in history first)
            if (!this.streamComplete) {
                this.setLoading(false);
                return;
            }

            // Wait for async approval preflights before deciding whether the user needs to approve.
            if ((this.pendingToolChecks || 0) > 0) {
                this.setLoading(false);
                return;
            }

            // Wait for all tools to finish executing
            if (this.executingToolCount > 0) {
                return;
            }

            // Wait for user to approve/deny pending actions
            if (this.pendingActions && this.pendingActions.length > 0) {
                this.setLoading(false);
                return;
            }

            // All tools resolved - now send all results to the LLM
            var allResults = this.pendingToolResults;
            this.pendingToolResults = [];
            if (this.rememberToolResultForInspection) {
                var mutatedFilePaths = this.getSuccessfulFileMutationPaths
                    ? this.getSuccessfulFileMutationPaths(allResults)
                    : {};
                if (this.invalidateReadFileInspectionCacheForPaths) {
                    this.invalidateReadFileInspectionCacheForPaths(mutatedFilePaths);
                }
                allResults.forEach(function(result) {
                    var readFilePath = self.getReadFileResultPath
                        ? self.getReadFileResultPath(result)
                        : '';
                    if (readFilePath && mutatedFilePaths[readFilePath]) {
                        return;
                    }
                    self.rememberToolResultForInspection(result);
                });
            }

            var navigateResult = allResults.find(function(r) {
                return r.name === 'navigate' && r.success && r.result && r.result.url;
            });

            if (provider === 'anthropic') {
                var toolResults = allResults.map(function(r) {
                    return {
                        type: 'tool_result',
                        tool_use_id: r.id,
                        is_error: r.success === false ? true : undefined,
                        content: self.stringifyResolvedToolResultForProvider(r, provider)
                    };
                });
                this.messages.push(this.createStoredMessage('user', toolResults));
            } else {
                allResults.forEach(function(r) {
                    var content = self.stringifyResolvedToolResultForProvider(r, provider);
                    self.messages.push(self.createStoredMessage('tool', content, {
                        tool_call_id: r.id
                    }));
                });
            }

            var sentQueuedMessages = this.flushQueuedMessages
                ? this.flushQueuedMessages(provider, {
                    appendToLastToolResultMessage: provider === 'anthropic'
                })
                : false;

            this.updateTokenCount();

            // Tool call callbacks run only after the results are in the message
            // history and the conversation is saved: a callback may navigate away
            // (e.g. reload the page), and the page-exit save must not persist a
            // tool_use without its tool_result, or the reloaded conversation would
            // ask for the same execution again.
            this.autoSaveConversation();
            allResults.forEach(function(result) {
                if (self.notifyToolCallCallbacks) {
                    self.notifyToolCallCallbacks(result, result._provider || provider);
                }
            });

            if (navigateResult && !sentQueuedMessages) {
                var suggestionContent = this.getNavigationSuggestionContent(navigateResult.result);
                var suggestionMessage = this.createStoredMessage('assistant', suggestionContent);
                this.messages.push(suggestionMessage);
                this.addMessage('assistant', suggestionContent, null, { timestamp: suggestionMessage._ts });
                this.updateTokenCount();
                this.setLoading(false);
                this.autoSaveConversation();
                return;
            }

            if (sentQueuedMessages) {
                this.toolCallRounds = 0;
                this.consecutiveFailedToolRounds = 0;
                this.usesCodingToolWorkflow = false;
                this.callLLM();
                return;
            }

            if (this.maybeStopForToolRoundLimit(allResults)) {
                this.continuingToolLoop = true;
                this.callLLM();
                return;
            }

            this.continuingToolLoop = true;
            this.callLLM();
        },

        confirmAction: function(actionId, confirmed) {
            var action = this.pendingActions.find(function(a) {
                return a.id === actionId;
            });

            if (!action) return;

            this.removePendingActions([action]);

            if (confirmed) {
                this.executeApprovedActions([action], action.provider);
            } else {
                this.skipActions([action], action.provider);
            }
        },

        confirmAllActions: function(confirmed) {
            var actions = this.pendingActions.slice();
            if (actions.length === 0) {
                this.showToolApprovalModal();
                return;
            }

            this.removePendingActions(actions);

            if (confirmed) {
                this.executeApprovedActions(actions, actions[0].provider);
            } else {
                this.skipActions(actions, actions[0].provider);
            }
        },

        confirmMatchingAutoApprovedActions: function(actionId) {
            var self = this;
            var clickedAction = (this.pendingActions || []).find(function(action) {
                return action.id === actionId;
            });

            if (!clickedAction) return;

            var autoApprovalKey = this.getAutoApprovalKey(clickedAction);
            var actions = autoApprovalKey
                ? this.pendingActions.filter(function(action) {
                    return self.getAutoApprovalKey(action) === autoApprovalKey;
                })
                : [clickedAction];

            this.removePendingActions(actions);
            this.executeApprovedActions(actions, clickedAction.provider);
        },

        removePendingActions: function(actions) {
            var ids = {};
            actions.forEach(function(action) {
                ids[action.id] = true;
            });

            this.pendingActions = (this.pendingActions || []).filter(function(action) {
                return !ids[action.id];
            });

            this.refreshPendingActionsUI();
        },

        refreshPendingActionsUI: function() {
            if ((this.pendingActions || []).length > 1) {
                this.showPendingActionsHeader();
            } else {
                $('#ai-assistant-pending-actions-header').remove();
            }
            this.showToolApprovalModal();
        },

        executeApprovedActions: function(actions, provider) {
            var self = this;
            if (!actions || actions.length === 0) return;

            var resultProvider = provider || actions[0].provider || this.currentProvider;
            var providersById = {};

            actions.forEach(function(action) {
                providersById[action.id] = action.provider || resultProvider;
                self.setToolCardState(action.id, 'executing');
            });

            this.executingToolCount = (this.executingToolCount || 0) + actions.length;

            var promises = actions.map(function(action) {
                return self.executeSingleTool(action).catch(function(error) {
                    return {
                        id: action.id,
                        name: action.tool || action.name,
                        input: action.arguments,
                        result: { error: error.message || 'Tool failed' },
                        success: false
                    };
                });
            });

            Promise.all(promises).then(function(results) {
                return self.verifyPluginFileMutationResults(results);
            }).then(function(results) {
                return self.verifyActivatedPluginResults(results);
            }).then(function(results) {
                self.executingToolCount = Math.max(0, (self.executingToolCount || 0) - actions.length);
                results.forEach(function(result) {
                    if (result.success) {
                        self.setToolCardState(result.id, 'completed', {
                            output: self.getResolvedToolResultForProviderDisplay(result, providersById[result.id] || resultProvider)
                        });
                    } else {
                        var errorMsg = result.result?.error || 'Failed';
                        self.setToolCardState(result.id, 'error', { message: errorMsg, output: result.result });
                    }
                });
                results.forEach(function(result) {
                    result._provider = providersById[result.id] || resultProvider;
                });
                self.handleToolResults(results, resultProvider);
            }).catch(function(error) {
                self.executingToolCount = Math.max(0, (self.executingToolCount || 0) - actions.length);
                var failedResults = actions.map(function(action) {
                    self.setToolCardState(action.id, 'error', { message: error.message || 'Tool failed' });
                    return {
                        id: action.id,
                        name: action.tool || action.name,
                        input: action.arguments,
                        result: { error: error.message || 'Tool failed' },
                        success: false
                    };
                });
                self.handleToolResults(failedResults, resultProvider);
            });
        },

        skipActions: function(actions, provider) {
            var self = this;
            if (!actions || actions.length === 0) return;

            var resultProvider = provider || actions[0].provider || this.currentProvider;
            var skippedResults = actions.map(function(action) {
                self.setToolCardState(action.id, 'skipped');
                return {
                    id: action.id,
                    name: action.tool || action.name,
                    input: action.arguments,
                    result: { skipped: true, message: 'User declined to execute this action' },
                    success: false
                };
            });
            this.handleToolResults(skippedResults, resultProvider);
        },

        showToolApprovalModal: function() {
            if (typeof $ !== 'function') {
                return;
            }

            var self = this;
            var actions = this.pendingActions || [];
            var $overlay = $('#ai-tool-approval-overlay');

            if (actions.length === 0) {
                $overlay.remove();
                return;
            }

            if ($overlay.length === 0) {
                $overlay = $('<div id="ai-tool-approval-overlay" class="ai-tool-approval-overlay" role="dialog" aria-modal="true"></div>');
                var $dialog = $('<div class="ai-tool-approval-dialog" tabindex="-1"></div>');
                var $header = $('<div class="ai-tool-approval-header"></div>');
                var $heading = $('<div class="ai-tool-approval-heading"></div>');
                var $title = $('<strong></strong>');
                var $subtitle = $('<span></span>');
                var $close = $('<button type="button" class="ai-tool-approval-close">&times;</button>')
                    .attr('aria-label', __('Keep approval pending', 'ai-assistant'));
                var $body = $('<div class="ai-tool-approval-body"></div>');

                $heading.append($title, $subtitle);
                $header.append($heading, $close);
                $dialog.append($header, $body);
                $overlay.append($dialog);
                $('body').append($overlay);
            }

            var count = actions.length;
            var $dialog = $overlay.find('.ai-tool-approval-dialog');
            var $body = $overlay.find('.ai-tool-approval-body').empty();
            var $title = $overlay.find('.ai-tool-approval-heading strong');
            var $subtitle = $overlay.find('.ai-tool-approval-heading span');

            /* translators: %d: Number of tool requests awaiting approval. */
            var approvalCount = sprintf(_n('%d approval required', '%d approvals required', count, 'ai-assistant'), count);
            $title.text(count === 1 ? __('Approval required', 'ai-assistant') : approvalCount);
            $subtitle.text(__('Review tool requests before the assistant changes the site.', 'ai-assistant'));

            actions.forEach(function(action) {
                var $item = $('<div class="ai-tool-approval-item"></div>').attr('data-tool-id', action.id);
                var $summary = $('<div class="ai-tool-approval-summary"></div>');
                var $meta = $('<div class="ai-tool-approval-meta"></div>');
                var $tool = $('<span class="ai-tool-approval-tool"></span>').text(action.tool || 'tool');
                var $desc = $('<span class="ai-tool-approval-desc"></span>').text(action.description || self.getActionDescription(action.tool, action.arguments || {}));
                var $actions = $('<div class="ai-tool-approval-actions"></div>');
                var hasAbilityDetails = !!action.abilityDetails;

                $meta.append($tool, $desc);
                if (hasAbilityDetails) {
                    $desc.append(
                        $('<button type="button" class="ai-ability-info-toggle" aria-expanded="false"></button>')
                            .attr('aria-label', __('Show ability details', 'ai-assistant'))
                            .text(__("What's this?", 'ai-assistant'))
                            .attr('data-tool-id', action.id)
                    );
                }
                $summary.append($meta);

                var args = action.arguments || {};
                var isAbilityExecute = action.tool === 'ability' &&
                    args.action === 'execute' &&
                    args.ability;
                var isRestApiWrite = action.tool === 'rest_api' &&
                    (args.method || 'GET').toUpperCase() !== 'GET';
                var restApiPattern = isRestApiWrite
                    ? (args.method || 'POST').toUpperCase() + ' ' + (args.path || '/')
                    : '';

                $actions.append(
                    $('<button type="button" class="ai-tool-skip ai-skip-btn"></button>').text(__('Skip', 'ai-assistant')).attr('data-tool-id', action.id),
                    $('<button type="button" class="ai-tool-approve ai-approve-btn"></button>').text(__('Approve', 'ai-assistant')).attr('data-tool-id', action.id)
                );

                if (isAbilityExecute) {
                    $actions.append(
                        $('<button type="button" class="ai-tool-approve-always ai-always-approve-btn"></button>')
                            .text(__('Always approve', 'ai-assistant'))
                            .attr('data-tool-id', action.id)
                            .attr('data-ability', args.ability)
                    );
                }

                if (isRestApiWrite) {
                    $actions.append(
                        $('<button type="button" class="ai-tool-approve-always ai-always-approve-btn"></button>')
                            .text(__('Always approve', 'ai-assistant'))
                            .attr('data-tool-id', action.id)
                            .attr('data-rest-api', restApiPattern)
                    );
                }

                $summary.append($actions);
                $item.append($summary);

                if (hasAbilityDetails) {
                    $item.append(
                        $('<div class="ai-ability-approval-slot" hidden></div>').attr('data-tool-id', action.id)
                    );
                }

                var preview = self.getActionContentPreview(action.tool, args);
                if (preview) {
                    var contentStr = typeof preview.content === 'string' ? preview.content : String(preview.content || '');
                    contentStr = contentStr.trim();
                    var lineCount = (contentStr.match(/\n/g) || []).length + 1;
                    var autoExpand = lineCount <= 5;
                    var $preview = $('<div class="ai-action-preview' + (autoExpand ? ' expanded' : '') + '"></div>')
                        .attr('data-language', preview.language || '')
                        .attr('data-is-edit', preview.isEdit ? '1' : '0');
                    var previewLabel = preview.isEdit ? __('Show changes', 'ai-assistant') : __('Show content', 'ai-assistant');
                    var $toggle = $('<button type="button" class="ai-action-preview-toggle"></button>');
                    $toggle.append(
                        $('<span class="ai-action-preview-icon" aria-hidden="true">&gt;</span>'),
                        /* translators: %d: Number of lines in the content preview. */
                        document.createTextNode(previewLabel + ' (' + sprintf(_n('%d line', '%d lines', lineCount, 'ai-assistant'), lineCount) + ')')
                    );
                    var $content = $('<div class="ai-action-preview-content"><pre class="ai-code-preview"></pre></div>');
                    $preview.append($toggle, $content);
                    $item.append($preview);

                    if (typeof self.highlightCode === 'function') {
                        self.highlightCode($content.find('pre')[0], contentStr, preview.language, preview.isEdit);
                    } else {
                        $content.find('pre').text(contentStr);
                    }
                } else if (args && Object.keys(args).length > 0) {
                    var argsJson = JSON.stringify(args, null, 2);
                    if (argsJson && argsJson !== 'null') {
                        var $details = $('<details class="ai-tool-approval-params"><summary></summary><pre></pre></details>');
                        $details.find('summary').text(__('Parameters', 'ai-assistant'));
                        $details.find('pre').text(argsJson);
                        $item.append($details);
                    }
                }

                $body.append($item);
            });

            $overlay.show();
            $dialog.trigger('focus');
        },

        toggleAbilityApprovalDetails: function($button) {
            var toolId = $button.attr('data-tool-id');
            if (!toolId) return;

            var $scope = $button.closest('.ai-tool-approval-item, .ai-tool-card');
            if (!$scope.length) return;

            var $slot = $scope.children('.ai-ability-approval-slot');
            if (!$slot.length) {
                $slot = $('<div class="ai-ability-approval-slot" hidden></div>').attr('data-tool-id', toolId);
                var $actions = $scope.children('.ai-tool-card-actions');
                if ($actions.length) {
                    $slot.insertBefore($actions);
                } else {
                    $scope.append($slot);
                }
            }

            var expanded = $button.attr('aria-expanded') === 'true';
            if (expanded) {
                $button.attr('aria-expanded', 'false');
                $slot.attr('hidden', true).empty();
                return;
            }

            var source = this.pendingActions.find(function(action) {
                return action.id === toolId;
            });
            if (!source && this.toolCardsState && this.toolCardsState[toolId]) {
                source = this.toolCardsState[toolId];
            }
            if (!source || !source.abilityDetails) return;

            var usedArguments = this.getAbilityUsedArguments(source.name || source.tool, source.arguments || {});
            $scope.find('.ai-ability-info-toggle[aria-expanded="true"]').attr('aria-expanded', 'false');
            $button.attr('aria-expanded', 'true');
            $slot.empty().append(this.renderAbilityApprovalDetails(source.abilityDetails, usedArguments));
            $slot.removeAttr('hidden');
        },

        getAbilityUsedArguments: function(toolName, args) {
            args = args || {};
            var values = args.arguments || {};

            if (typeof values === 'string') {
                try {
                    values = JSON.parse(values);
                } catch (e) {
                    values = {};
                }
            }

            return values && typeof values === 'object' && !Array.isArray(values) ? values : {};
        },

        renderAbilityApprovalDetails: function(details, usedArguments) {
            details = details || {};
            usedArguments = usedArguments || {};
            var self = this;
            var parametersByName = {};
            (Array.isArray(details.parameters) ? details.parameters : []).forEach(function(parameter) {
                if (parameter && parameter.name) {
                    parametersByName[parameter.name] = parameter;
                }
            });
            var usedNames = Object.keys(usedArguments);
            var $details = $('<div class="ai-ability-approval-details"></div>');
            var $body = $('<div class="ai-ability-approval-body"></div>');
            var $header = $('<div class="ai-ability-info-header"></div>');

            $header.append($('<code></code>').text(details.id || ''));
            if (details.readonly) {
                $header.append($('<span class="ai-ability-badge ai-ability-badge-readonly"></span>').text(__('Read-only', 'ai-assistant')));
            } else if (details.destructive) {
                $header.append($('<span class="ai-ability-badge ai-ability-badge-destructive"></span>').text(__('Destructive', 'ai-assistant')));
            }
            if (details.approved) {
                $header.append($('<span class="ai-ability-badge ai-ability-badge-approved"></span>').text(__('Always approved', 'ai-assistant')));
            }
            $body.append($header);

            if (details.label && details.label !== details.id) {
                $body.append($('<div class="ai-ability-info-label"></div>').text(details.label));
            }

            $body.append(
                $('<p class="description ai-ability-info-description"></p>')
                    .text(details.description || __('No description provided.', 'ai-assistant'))
            );

            $body.append($('<div class="ai-ability-params-heading"></div>').text(__('Parameters', 'ai-assistant')));
            if (!usedNames.length) {
                $body.append($('<p class="description ai-ability-no-params"></p>').text(__('No parameters used.', 'ai-assistant')));
            } else {
                var $list = $('<div class="ai-ability-param-list"></div>');
                usedNames.forEach(function(name) {
                    var parameter = parametersByName[name] || { name: name, type: 'any' };
                    var value = usedArguments[name];
                    var valueText = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
                    if (valueText === undefined) {
                        valueText = String(value);
                    }
                    var $param = $('<div class="ai-ability-param"></div>');
                    var $head = $('<div class="ai-ability-param-head"></div>');
                    $head.append($('<code></code>').text(name));
                    $head.append($('<span class="ai-ability-param-type"></span>').text(parameter.type || 'any'));
                    if (parameter.required) {
                        $head.append($('<span class="ai-ability-param-required"></span>').text(__('Required', 'ai-assistant')));
                    }
                    $param.append($head);
                    if (parameter.description) {
                        $param.append($('<div class="description ai-ability-param-description"></div>').text(parameter.description));
                    }
                    $param.append($('<pre class="ai-ability-param-value"></pre>').text(valueText));
                    $list.append($param);
                });
                $body.append($list);
            }

            $details.append($body);
            return $details;
        },

        hideToolApprovalModal: function() {
            if (typeof $ !== 'function') {
                return;
            }

            $('#ai-tool-approval-overlay').hide();
        },

        describeSql: function(sql) {
            var s = sql.trim().replace(/\s+/g, ' ');
            var verb = (s.match(/^(\w+)/) || [])[1] || 'Query';
            verb = verb.toUpperCase();
            var table;
            if (verb === 'SELECT' || verb === 'DELETE') {
                table = (s.match(/\bFROM\s+([\w,\s`"]+?)(?:\s+WHERE|\s+JOIN|\s+LIMIT|\s+ORDER|\s+GROUP|$)/i) || [])[1];
                if (table) table = table.replace(/[`"]/g, '').trim();
            } else if (verb === 'UPDATE') {
                table = (s.match(/^UPDATE\s+([\w`"]+)/i) || [])[1];
                if (table) table = table.replace(/[`"]/g, '').trim();
            } else if (verb === 'INSERT') {
                table = (s.match(/\bINTO\s+([\w`"]+)/i) || [])[1];
                if (table) table = table.replace(/[`"]/g, '').trim();
            } else if (verb === 'DESCRIBE' || verb === 'DESC' || verb === 'SHOW') {
                return s.length > 40 ? s.substring(0, 40) + '...' : s;
            }
            return table ? verb + ' from ' + table : verb;
        },

        truncateToolDescriptionText: function(value, maxLength) {
            var text = String(value || '');
            maxLength = maxLength || 40;
            return text.substring(0, maxLength) + (text.length > maxLength ? '...' : '');
        },

        formatToolByteCount: function(value) {
            var bytes = parseInt(value, 10);
            if (!Number.isFinite(bytes) || bytes < 0) {
                return '';
            }
            if (typeof this.formatBytes === 'function') {
                return this.formatBytes(bytes);
            }
            return bytes + ' bytes';
        },

        formatToolInteger: function(value) {
            var number = parseInt(value, 10);
            return Number.isFinite(number) ? number : null;
        },

        getFindScopeLabel: function(args) {
            var path = args && args.path ? String(args.path) : '';
            path = path.replace(/^\/+|\/+$/g, '');
            return path && path !== '.' ? path : 'wp-content';
        },

        getReadFileDescription: function(args) {
            args = args || {};
            var description = 'Read: ' + (args.path || 'unknown');
            var details = [];
            var search = args.search ? String(args.search) : '';

            if (search) {
                description += ' around "' + this.truncateToolDescriptionText(search, 40) + '"';

                var occurrence = this.formatToolInteger(args.occurrence);
                if (occurrence && occurrence > 1) {
                    details.push('match ' + occurrence);
                }

                var beforeLines = this.formatToolInteger(args.before_lines);
                if (beforeLines && beforeLines > 0) {
                    details.push(beforeLines + ' before');
                }

                var afterLines = this.formatToolInteger(args.after_lines);
                if (afterLines !== null && afterLines >= 0) {
                    details.push(afterLines + ' after');
                }
            } else {
                var offset = this.formatToolInteger(args.offset);
                if (offset && offset > 0) {
                    details.push('offset ' + offset);
                } else if (args.offset !== undefined) {
                    details.push('offset 0');
                }
            }

            if (args.max_length !== undefined) {
                var maxLength = this.formatToolByteCount(args.max_length);
                if (maxLength) {
                    details.push('max ' + maxLength);
                }
            }

            return details.length ? description + ' (' + details.join(', ') + ')' : description;
        },

        getFindDescription: function(args) {
            args = args || {};
            var scope = this.getFindScopeLabel(args);

            if (args.text) {
                var text = this.truncateToolDescriptionText(args.text, 30);
                var details = [];
                if (args.file_pattern) {
                    details.push(args.file_pattern);
                }
                if (args.mode && args.mode !== 'snippets') {
                    details.push(args.mode);
                }
                if (args.max_results !== undefined) {
                    details.push('max ' + args.max_results);
                }

                var prefix = args.mode === 'paths' ? 'Find matching files in ' : 'Search in ';
                var description = prefix + scope + ' for: "' + text + '"';
                return details.length ? description + ' (' + details.join(', ') + ')' : description;
            }

            if (args.glob) {
                return 'Find files in ' + scope + ': ' + args.glob;
            }

            return 'List: ' + scope;
        },

        getActionDescription: function(toolName, args) {
            switch (toolName) {
                case 'read_file':
                    return this.getReadFileDescription(args);
                case 'write_file':
                    return 'Write: ' + (args.path || 'unknown');
                case 'edit_file':
                    var editCount = args.edits ? args.edits.length : 0;
                    return 'Edit: ' + (args.path || 'unknown') + ' (' + editCount + ' change' + (editCount !== 1 ? 's' : '') + ')';
                case 'delete_file':
                    return 'Delete: ' + (args.path || 'unknown');
                case 'find':
                    return this.getFindDescription(args);
                // Legacy tool names (backward compat with saved conversations)
                case 'list_directory':
                    return 'List: ' + (args.path || 'wp-content');
                case 'search_files':
                    return 'Search files: ' + (args.pattern || 'unknown');
                case 'search_content':
                    return 'Search for: "' + (args.needle || '').substring(0, 30) + (args.needle && args.needle.length > 30 ? '...' : '') + '"';
                case 'db_query':
                    return this.describeSql(args.sql || '');
                case 'inspect_tool_result':
                    var inspectDescription = 'Inspect cached result';
                    if (args.path) {
                        inspectDescription += ': ' + args.path;
                    }
                    var inspectLimits = [];
                    if (args.search) {
                        var inspectSearch = String(args.search);
                        inspectDescription += ' around "' + inspectSearch.substring(0, 40) + (inspectSearch.length > 40 ? '...' : '') + '"';
                        if (args.occurrence !== undefined) {
                            inspectLimits.push('match ' + (parseInt(args.occurrence, 10) || 1));
                        }
                        if (args.before_lines !== undefined || args.after_lines !== undefined) {
                            inspectLimits.push(
                                (parseInt(args.before_lines, 10) || 0) + ' before/' +
                                (parseInt(args.after_lines, 10) || 0) + ' after'
                            );
                        }
                    }
                    if (args.item_offset !== undefined || args.max_items !== undefined) {
                        var itemOffset = parseInt(args.item_offset, 10) || 0;
                        var maxItems = parseInt(args.max_items, 10) || 0;
                        inspectLimits.push(maxItems > 0 ? 'items ' + itemOffset + '-' + (itemOffset + maxItems - 1) : 'items from ' + itemOffset);
                    } else if (args.offset !== undefined || args.max_length !== undefined) {
                        var textOffset = parseInt(args.offset, 10) || 0;
                        var maxLength = parseInt(args.max_length, 10) || 0;
                        inspectLimits.push(maxLength > 0 ? 'chars ' + textOffset + '-' + (textOffset + maxLength - 1) : 'offset ' + textOffset);
                    }
                    if (inspectLimits.length) {
                        inspectDescription += ' (' + inspectLimits.join(', ') + ')';
                    }
                    return inspectDescription;
                case 'install_plugin':
                    return 'Install plugin: ' + (args.slug || 'unknown') + (args.activate ? ' (+ activate)' : '');
                case 'run_php':
                    return 'Run PHP code';
                case 'rest_api':
                    if (!args.method && !args.path) {
                        return 'REST API request';
                    }
                    return (args.method || 'REST').toUpperCase() + ' ' + (args.path || '(pending path)') +
                           (args.params ? '?' + new URLSearchParams(args.params).toString() : '');
                case 'navigate':
                    return 'Suggest link: ' + (args.link_text || args.url || 'unknown');
                case 'get_page_snippet':
                    return 'Get page snippet: ' + (args.selector || 'body');
                case 'delegate':
                    switch (args.task_type) {
                        case 'codebase_investigation':
                            return 'Delegate code investigation' + (args.target ? ': ' + args.target : '');
                        case 'conversation_recall':
                            return 'Delegate conversation recall' + (args.target ? ': ' + args.target : '');
                        case 'page_inspection':
                            return 'Delegate page inspection' + (args.target ? ': ' + args.target : '');
                        default:
                            return 'Delegate read-only task';
                    }
                case 'environment_info':
                    return 'Get environment info';
                case 'ability':
                    if (args.action === 'list') {
                        return 'List abilities' + (args.category ? ' (' + args.category + ')' : '');
                    }
                    if (args.action === 'get') {
                        return args.ability ? 'Get ability: ' + args.ability : 'Get ability…';
                    }
                    if (args.action === 'execute') {
                        var abilityHint = '';
                        if (args.arguments) {
                            abilityHint = args.arguments.username || args.arguments.name ||
                                          args.arguments.query || args.arguments.group_slug || '';
                        }
                        return args.ability
                            ? 'Execute: ' + args.ability + (abilityHint ? ' (' + abilityHint + ')' : '')
                            : 'Execute ability…';
                    }
                    return 'Ability…';
                // Legacy ability tool names
                case 'list_abilities':
                    return 'List abilities' + (args.category ? ' (' + args.category + ')' : '');
                case 'get_ability':
                    return 'Get ability: ' + (args.ability || 'unknown');
                case 'execute_ability':
                    var abilityName = args.ability || 'unknown';
                    var abilityInput = args.arguments || {};
                    var legacyHint = abilityInput.username || abilityInput.name ||
                                      abilityInput.query || abilityInput.group_slug || '';
                    return 'Execute: ' + abilityName + (legacyHint ? ' (' + legacyHint + ')' : '');
                case 'skill':
                    if (args.action === 'list') {
                        return 'List skills' + (args.category ? ' (' + args.category + ')' : '');
                    }
                    return 'Get skill: ' + (args.skill || 'unknown');
                default:
                    return toolName;
            }
        },

        showPendingActionsHeader: function() {
            var $container = this.getToolCardsContainer();
            var $header = $('#ai-assistant-pending-actions-header');

            if ($header.length === 0) {
                $header = $('<div id="ai-assistant-pending-actions-header">' +
                    '<span>' + (aiAssistantConfig.strings?.bulkConfirmTitle || 'Approve Actions') + '</span>' +
                    '<div class="ai-pending-bulk-actions">' +
                    '<button id="ai-confirm-all" class="button button-primary button-small ai-approve-btn">' +
                    (aiAssistantConfig.strings?.approveAll || 'Approve All') + '</button>' +
                    '<button id="ai-skip-all" class="button button-small ai-skip-btn">' +
                    (aiAssistantConfig.strings?.skipAll || 'Skip All') + '</button>' +
                    '</div></div>');
                $container.prepend($header);
            }
            this.scrollToBottom();
        },

        showPendingActions: function(actions) {
            // Legacy function - now uses tool cards instead
            var self = this;

            if (actions.length === 0) {
                return;
            }

            // Ensure tool cards exist for these actions
            actions.forEach(function(action) {
                if (!self.toolCardsState || !self.toolCardsState[action.id]) {
                    self.showToolProgress(action.tool, 0, action.id);
                    self.updateToolCardDescription(action.id, action.tool, action.arguments);
                }
                self.setToolCardState(action.id, 'pending');
            });

            if (actions.length > 1) {
                this.showPendingActionsHeader();
            }
        },

        getLanguageFromPath: function(path) {
            if (!path) return null;
            var ext = path.split('.').pop().toLowerCase();
            var modeMap = {
                'php': 'php',
                'js': 'javascript',
                'jsx': 'jsx',
                'ts': 'javascript',
                'tsx': 'jsx',
                'css': 'css',
                'scss': 'css',
                'less': 'css',
                'html': 'htmlmixed',
                'htm': 'htmlmixed',
                'xml': 'xml',
                'json': 'json',
                'md': 'markdown',
                'sql': 'sql',
                'sh': 'shell',
                'bash': 'shell',
                'yml': 'yaml',
                'yaml': 'yaml'
            };
            return modeMap[ext] || null;
        },

        getActionContentPreview: function(toolName, args) {
            var self = this;
            var content = null;
            var isEdit = false;
            var language = null;

            switch (toolName) {
                case 'write_file':
                case 'append_file':
                    if (args.content) {
                        content = typeof args.content === 'string' ? args.content : JSON.stringify(args.content, null, 2);
                        language = this.getLanguageFromPath(args.path);
                    }
                    break;
                case 'edit_file':
                    isEdit = true;
                    language = this.getLanguageFromPath(args.path);
                    if (args.edits && Array.isArray(args.edits)) {
                        var diffLines = [];
                        args.edits.forEach(function(edit, i) {
                            if (i > 0) diffLines.push('');
                            diffLines.push('--- Edit ' + (i + 1) + ' ---');

                            var search = typeof edit.search === 'string' ? edit.search : String(edit.search || '');
                            var replace = typeof edit.replace === 'string' ? edit.replace : String(edit.replace || '');
                            var diff = self.generateSmartDiff(search, replace);
                            diffLines = diffLines.concat(diff);
                        });
                        content = diffLines.join('\n');
                    }
                    break;
                case 'run_php':
                    if (args.code) {
                        content = typeof args.code === 'string' ? args.code : JSON.stringify(args.code, null, 2);
                        language = 'php';
                    }
                    break;
                case 'execute_ability':
                    if (args.arguments && Object.keys(args.arguments).length > 0) {
                        content = JSON.stringify(args.arguments, null, 2);
                        language = 'json';
                    }
                    break;
                case 'ability':
                    if (args.action === 'execute' && args.arguments && Object.keys(args.arguments).length > 0) {
                        content = JSON.stringify(args.arguments, null, 2);
                        language = 'json';
                    }
                    break;
            }

            if (!content) return null;

            return { content: content, isEdit: isEdit, language: language };
        },

        generateSmartDiff: function(search, replace) {
            var searchLines = search.split('\n');
            var replaceLines = replace.split('\n');
            var result = [];

            var prefixCount = 0;
            while (prefixCount < searchLines.length &&
                   prefixCount < replaceLines.length &&
                   searchLines[prefixCount] === replaceLines[prefixCount]) {
                prefixCount++;
            }

            var suffixCount = 0;
            while (suffixCount < (searchLines.length - prefixCount) &&
                   suffixCount < (replaceLines.length - prefixCount) &&
                   searchLines[searchLines.length - 1 - suffixCount] === replaceLines[replaceLines.length - 1 - suffixCount]) {
                suffixCount++;
            }

            var contextBefore = Math.min(prefixCount, 2);
            var prefixStart = prefixCount - contextBefore;

            if (prefixStart > 0) {
                result.push('  ... (' + prefixStart + ' unchanged lines)');
            }

            for (var i = prefixStart; i < prefixCount; i++) {
                result.push('  ' + searchLines[i]);
            }

            var searchMiddleEnd = searchLines.length - suffixCount;
            for (var i = prefixCount; i < searchMiddleEnd; i++) {
                result.push('- ' + searchLines[i]);
            }

            var replaceMiddleEnd = replaceLines.length - suffixCount;
            for (var i = prefixCount; i < replaceMiddleEnd; i++) {
                result.push('+ ' + replaceLines[i]);
            }

            var contextAfter = Math.min(suffixCount, 2);
            var suffixStart = searchLines.length - suffixCount;

            for (var i = suffixStart; i < suffixStart + contextAfter; i++) {
                result.push('  ' + searchLines[i]);
            }

            if (suffixCount > contextAfter) {
                result.push('  ... (' + (suffixCount - contextAfter) + ' unchanged lines)');
            }

            return result;
        }
    });

})(jQuery);
