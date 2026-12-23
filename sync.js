// Sincronização com a conta. As tarefas continuam lidas e gravadas neste
// navegador (por isso o app segue funcionando se a conexão cair); este arquivo
// envia ao servidor o que mudou aqui e junta o que mudou em outros aparelhos.
// Sem conta (página aberta sem o servidor), não faz nada.
(function () {
    "use strict";

    const { accountId: account_id, storagePrefix: storage_prefix } = window.tasksApi;
    if (!account_id) {
        return;
    }

    const send_delay_ms = 1500;
    const check_interval_ms = 30000;
    const tasks_key = storage_prefix + tasksDoc.storageKeys.tasks;
    const notes_key = storage_prefix + tasksDoc.storageKeys.notes;
    const recent_key = storage_prefix + tasksDoc.storageKeys.recent;
    const theme_key = `${storage_prefix}checklist.theme`;
    const data_keys = [tasks_key, notes_key, recent_key, theme_key];
    // Último documento igual nos dois lados: { rev, doc }. O rev identifica uma
    // versão do documento no servidor.
    const base_key = `${storage_prefix}checklist.sync.base`;
    // Envio ainda sem resposta: { rev, baseRev, doc }. Pode ser repetido à
    // vontade: o servidor reconhece o rev e não aplica duas vezes.
    const outgoing_key = `${storage_prefix}checklist.sync.outgoing`;
    // Uma chave para cada rev que saiu deste navegador (ver applyRemoteDoc).
    const own_rev_prefix = `${storage_prefix}checklist.sync.own.`;
    // Existe quando tudo o que está aqui também está no servidor (login.js).
    const sent_key = `${storage_prefix}checklist.sync.sent`;
    // Marca a cópia que a página de entrada deve apagar (login.js).
    const temporary_key = `${storage_prefix}checklist.sync.temporary`;

    const sync_status = document.getElementById("sync-status");
    const sync_problem = document.getElementById("sync-problem");
    const sync_link = document.getElementById("sync-login");
    let send_timer = null;
    let check_timer = null;
    let running_sync = null;
    let run_again = false;
    let has_base = false;
    let is_stopped = false;
    let is_leaving = false;

    // -------------------------------------------------------------- Situação
    function showStatus(text) {
        sync_status.textContent = text;
        sync_status.hidden = false;
        sync_problem.textContent = "";
    }

    function showProblem(text) {
        // Escrito de novo a cada tentativa, o mesmo aviso seria repetido pelos
        // leitores de tela.
        if (sync_problem.textContent !== text) {
            sync_problem.textContent = text;
        }
        sync_status.hidden = true;
    }

    // Esta página não tem mais como sincronizar: só abrindo outra.
    function stopSync(text, link_text, href) {
        is_stopped = true;
        showProblem(text);
        sync_link.textContent = link_text;
        sync_link.href = href;
        sync_link.hidden = false;
    }

    // ------------------------------------------------- Dados neste navegador
    function readJson(key) {
        try {
            return JSON.parse(window.localStorage.getItem(key));
        } catch (error) {
            return null;
        }
    }

    function readBase() {
        const base = readJson(base_key);
        if (!base || !base.rev || !base.doc) {
            return { rev: null, doc: tasksDoc.createDoc({}) };
        }
        has_base = true;
        return base;
    }

    // Um dado ausente ou ilegível conta como "não mudou"; senão pareceria que
    // tudo foi excluído, e a exclusão iria para os outros aparelhos.
    function readLocalDoc(base_doc) {
        const tasks = readJson(tasks_key);
        const recent = readJson(recent_key);
        return tasksDoc.createDoc({
            theme: window.localStorage.getItem(theme_key) || base_doc.theme,
            tasks: Array.isArray(tasks) ? tasks : base_doc.tasks,
            notes: window.localStorage.getItem(notes_key) ?? base_doc.notes,
            recent: Array.isArray(recent) ? recent : base_doc.recent
        });
    }

    function removeKeys(prefix) {
        Object.keys(window.localStorage)
            .filter((key) => key.startsWith(prefix))
            .forEach((key) => window.localStorage.removeItem(key));
    }

    function hasUnsentChanges() {
        const base = readBase();
        return readJson(outgoing_key) !== null || !tasksDoc.isSameDoc(readLocalDoc(base.doc), base.doc);
    }

    // Grava tudo ou nada: só uma parte faria o que veio do servidor parecer
    // criado ou excluído aqui. Para saber se cabe, ocupa antes o mesmo espaço
    // (com folga) no lugar do envio, que não vale mais.
    function writeAll(entries) {
        const growth = entries.reduce((total, [key, value]) => {
            const old_value = window.localStorage.getItem(key) || "";
            return total + Math.max(0, value.length - old_value.length);
        }, 1000);
        window.localStorage.setItem(outgoing_key, " ".repeat(growth));
        window.localStorage.removeItem(outgoing_key);
        entries.forEach(([key, value]) => window.localStorage.setItem(key, value));
    }

    // Só o que está gravado no navegador entra na sincronização.
    function requireSaved() {
        if (!window.tasksApp.saveAgain()) {
            throw new Error("Há alterações desta aba que não couberam no navegador.");
        }
    }

    // Junta o que veio do servidor com o que está gravado agora e mostra na
    // tela. Nada aqui espera (await): os dados não mudam no meio.
    function applyRemoteDoc({ rev, doc, known }) {
        requireSaved();
        const base = readBase();
        const local_doc = readLocalDoc(base.doc);
        // Uma versão que saiu deste mesmo navegador (de outra aba, por exemplo)
        // já é a base do que está aqui: não há nada de novo nela.
        const is_own = window.localStorage.getItem(own_rev_prefix + rev) !== null;
        const common_doc = known ? base.doc : null;
        const merged_doc = tasksMerge.mergeDocs(is_own ? doc : common_doc, local_doc, doc);
        const entries = [[base_key, JSON.stringify({ rev: rev, doc: doc })]];
        // Mesmo vazia a lista fica gravada: sem ela, uma aba antiga que volta de
        // uma suspensão gravaria a que tinha (joinOtherTabs, no conf.js).
        if (!tasksDoc.isSameDoc(merged_doc.tasks, local_doc.tasks) || window.localStorage.getItem(tasks_key) === null) {
            entries.push([tasks_key, JSON.stringify(merged_doc.tasks)]);
        }
        if (merged_doc.notes !== local_doc.notes) {
            entries.push([notes_key, merged_doc.notes]);
        }
        if (!tasksDoc.isSameDoc(merged_doc.recent, local_doc.recent)) {
            entries.push([recent_key, JSON.stringify(merged_doc.recent)]);
        }
        if (merged_doc.theme !== local_doc.theme) {
            entries.push([theme_key, merged_doc.theme]);
        }
        writeAll(entries);
        applyTheme();
        window.tasksApp.reload();
    }

    function applyTheme() {
        const theme = window.localStorage.getItem(theme_key);
        if (theme) {
            window.tasksAppearance.setTheme(theme);
        }
    }

    // --------------------------------------------------------- Sincronização
    function prepareOutgoing() {
        const outgoing = readJson(outgoing_key);
        if (outgoing) {
            return outgoing;
        }
        const base = readBase();
        const local_doc = readLocalDoc(base.doc);
        // Sem base, primeiro é preciso ver o que já existe no servidor.
        if (base.rev === null || tasksDoc.isSameDoc(local_doc, base.doc)) {
            return null;
        }
        const new_outgoing = { rev: tasksDoc.createId(), baseRev: base.rev, doc: local_doc };
        window.localStorage.setItem(outgoing_key, JSON.stringify(new_outgoing));
        try {
            window.localStorage.setItem(own_rev_prefix + new_outgoing.rev, "1");
        } catch (error) {
            // Sem espaço para a marca, a versão não sai daqui.
            window.localStorage.removeItem(outgoing_key);
            throw error;
        }
        return new_outgoing;
    }

    async function request(...args) {
        const result = await window.tasksApi.request(...args);
        await window.tasksApp.catchUp();
        return result;
    }

    // Envia o que mudou aqui e busca o que mudou lá, até os dois lados ficarem
    // iguais. Depois de cada espera os dados são lidos de novo: o usuário pode
    // ter mexido no app, e outra aba pode ter sincronizado. Devolve a resposta
    // que impediu a sincronização, se houve uma.
    async function runSync() {
        await window.tasksApp.catchUp();
        for (let round = 0; round < 10 && !is_stopped; round += 1) {
            requireSaved();
            const outgoing = prepareOutgoing();
            if (outgoing) {
                const result = await request("PUT", "api/data", outgoing);
                if (is_stopped) {
                    return null;
                }
                if ((readJson(outgoing_key) || {}).rev !== outgoing.rev) {
                    continue; // outra aba já cuidou deste envio
                }
                if (result.ok) {
                    window.localStorage.setItem(base_key, JSON.stringify({ rev: outgoing.rev, doc: outgoing.doc }));
                    window.localStorage.removeItem(outgoing_key);
                } else if (result.status === 409 && result.data.doc) {
                    applyRemoteDoc(result.data);
                } else {
                    if (result.status === 400 || result.status === 413) {
                        // Recusado (ex.: grande demais): a próxima tentativa
                        // parte dos dados como estiverem na hora.
                        window.localStorage.removeItem(outgoing_key);
                    }
                    handleFailure(result);
                    return result;
                }
            } else {
                const { rev } = readBase();
                const result = await request("GET", `api/data?rev=${rev || ""}`);
                if (is_stopped) {
                    return null;
                }
                if (!result.ok) {
                    handleFailure(result);
                    return result;
                }
                if (readBase().rev !== rev || readJson(outgoing_key)) {
                    continue; // outra aba já buscou, ou deixou um envio a repetir
                }
                if (!result.data.unchanged) {
                    applyRemoteDoc(result.data);
                } else if (!hasUnsentChanges()) {
                    removeKeys(own_rev_prefix);
                    window.localStorage.setItem(sent_key, "1");
                    showStatus("Salvo na conta");
                    return null;
                }
            }
        }
        return null;
    }

    function handleFailure(result) {
        if (result.status === 401) {
            stopSync("Sua sessão terminou. As alterações ficam guardadas neste navegador.", "Entrar de novo", "login.html");
        } else if (result.data.reason === "other-account") {
            stopSync("Outra conta entrou neste navegador.", "Recarregar a página", "main.html");
        } else if (result.status === 0) {
            showProblem("Sem conexão com o servidor. As alterações ficam guardadas neste navegador.");
        } else {
            showProblem(result.message || "O servidor não conseguiu salvar. Nova tentativa em instantes.");
        }
    }

    async function runSafely() {
        try {
            return await runSync();
        } catch (error) {
            console.error("Não foi possível sincronizar.", error);
            showProblem("Falta espaço neste navegador para sincronizar com a conta.");
            return null;
        }
    }

    // Uma sincronização por vez, mesmo com várias abas abertas. Sem a trava (que
    // só existe em HTTPS e em localhost) também dá certo: runSync percebe a outra
    // aba. Por isso, se ela ficar parada em um aviso no meio da sincronização,
    // esta segue sozinha depois de 5 segundos.
    function takeTurn() {
        if (!navigator.locks) {
            return runSafely();
        }
        const options = { signal: AbortSignal.timeout(5000) };
        return navigator.locks.request(`${storage_prefix}sync`, options, runSafely).catch(runSafely);
    }

    function syncNow() {
        if (is_stopped) {
            return Promise.resolve();
        }
        if (running_sync) {
            run_again = true;
            return running_sync;
        }
        run_again = false;
        running_sync = takeTurn().finally(() => {
            running_sync = null;
            if (run_again) {
                syncNow();
            }
        });
        return running_sync;
    }

    // Chamada pelo conf.js a cada gravação.
    function scheduleSync() {
        window.localStorage.removeItem(sent_key);
        if (is_stopped) {
            return;
        }
        if (sync_problem.textContent === "") {
            showStatus("Salvando…");
        }
        if (send_timer === null) {
            send_timer = window.setTimeout(() => {
                send_timer = null;
                syncNow();
            }, send_delay_ms);
        }
    }

    // ----------------------------------------------------------- Sair da conta
    // Apaga a cópia da conta deste navegador e vai para a página de entrada.
    // As outras abas da conta percebem pelo evento storage e vão também.
    function leaveAccount() {
        window.tasksApi.forgetAccount(storage_prefix);
        openLoginPage();
    }

    // Outra aba saiu da conta: esta sai também.
    function followLogout() {
        if (window.tasksApp.hasUnsavedEdits()) {
            window.alert("Você saiu desta conta em outra aba. As alterações não salvas desta aba foram descartadas.");
        }
        openLoginPage();
    }

    // Chamada pelo conf.js antes de cada gravação: depois da saída, nada da conta
    // volta para este navegador. Uma aba que estava parada pode notar a saída só
    // aqui, antes de receber o evento storage.
    function hasLeft() {
        if (!is_leaving && has_base && window.localStorage.getItem(base_key) === null) {
            followLogout();
        }
        return is_leaving;
    }

    // A pessoa pediu para sair. Se a página for recarregada antes da resposta do
    // servidor, quem apaga a cópia da conta é a página de entrada (login.js).
    function markTemporary() {
        try {
            window.localStorage.setItem(temporary_key, "1");
        } catch (error) {
            // Sem espaço para a marca: a saída segue do mesmo jeito.
        }
    }

    function openLoginPage() {
        is_stopped = true;
        is_leaving = true;
        window.tasksApp.discardEdits();
        window.location.replace("login.html");
    }

    // Devolve uma mensagem se não deu para sair.
    async function logout() {
        // Se já há uma sincronização em andamento, a primeira volta só espera por
        // ela. Sem conexão, insistir só faria a pessoa esperar o dobro.
        for (let attempt = 0; attempt < 2 && hasUnsentChanges(); attempt += 1) {
            const failure = await syncNow();
            if (failure && failure.status === 0) {
                return failure.message;
            }
        }
        const question = "Há alterações que o servidor ainda não guardou. Se você sair, elas ficam só neste navegador, até esta conta entrar de novo nele. Sair mesmo assim?";
        if (hasUnsentChanges() && !(await window.tasksApp.askConfirm(question))) {
            return "Você continua na conta.";
        }
        markTemporary();
        const result = await request("POST", "api/logout", {});
        if (!result.ok && result.status !== 401) {
            return result.message;
        }
        // Confere só agora: outra aba pode ter mudado algo durante a espera.
        if (hasUnsentChanges()) {
            openLoginPage();
        } else {
            leaveAccount();
        }
        return "";
    }

    // --------------------------------------------------------------- Início
    // Roda antes do conf.js. Se a lista gravada aqui sumiu ou ficou ilegível, ou
    // se os lembretes sumiram, volta aos últimos que vieram do servidor.
    const { rev: base_rev, doc: base_doc } = readBase();
    if (base_doc.tasks.length > 0 && !Array.isArray(readJson(tasks_key))) {
        window.localStorage.setItem(tasks_key, JSON.stringify(base_doc.tasks));
    }
    if (base_doc.notes !== "" && window.localStorage.getItem(notes_key) === null) {
        window.localStorage.setItem(notes_key, base_doc.notes);
    }
    if (base_rev === null) {
        showStatus("Carregando…");
    }
    applyTheme();
    document.addEventListener("DOMContentLoaded", syncNow);
    window.setInterval(() => {
        if (document.visibilityState === "visible") {
            syncNow();
        }
    }, check_interval_ms);
    // Ao voltar para esta página, busca o que mudou nos outros aparelhos. Ao sair
    // dela, já envia o que falta: num celular, ela pode parar em seguida.
    document.addEventListener("visibilitychange", syncNow);
    window.addEventListener("online", syncNow);

    window.addEventListener("storage", (event) => {
        if (event.key === base_key && event.newValue === null && !is_leaving) {
            followLogout();
        } else if (event.key === sent_key && !is_stopped) {
            // Outra aba mudou algo ou terminou de enviar.
            if (event.newValue !== null && hasUnsentChanges()) {
                // Terminou sem ter visto a última mudança desta aba.
                scheduleSync();
            } else if (sync_problem.textContent !== "") {
                syncNow();
            } else {
                showStatus(event.newValue === null ? "Salvando…" : "Salvo na conta");
            }
        } else if (data_keys.includes(event.key) && check_timer === null) {
            // Se outra aba mudou algo no instante em que esta terminou de enviar,
            // ela não via a marca que devia tirar. Confere daqui a pouco, quando o
            // resto da gravação dela já chegou.
            check_timer = window.setTimeout(() => {
                check_timer = null;
                if (!is_stopped && window.localStorage.getItem(sent_key) !== null && hasUnsentChanges()) {
                    scheduleSync();
                }
            }, 50);
        }
        if (is_leaving) {
            // O resto da conta some do navegador em seguida; não é o usuário
            // excluindo tarefas (conf.js ouve este evento depois).
            event.stopImmediatePropagation();
        }
    });

    // Fechando a página: envia o que falta sem esperar a resposta. Se não
    // chegar, vai na próxima vez que o app abrir aqui.
    function sendBeforeLeaving() {
        if (!is_stopped) {
            const outgoing = prepareOutgoing();
            if (outgoing) {
                window.tasksApi.request("PUT", "api/data", outgoing, { keepalive: true, signal: undefined });
            }
        }
    }
    // Já antes de perguntar "Sair do site?" (conf.js): enquanto a pergunta fica
    // aberta, outra aba pode sair da conta, e esta gravaria de novo o que ela apagou.
    window.addEventListener("beforeunload", sendBeforeLeaving);
    window.addEventListener("pagehide", sendBeforeLeaving);

    // Voltando a esta página pelo histórico do navegador, a conta e os dados
    // podem ser outros.
    window.addEventListener("pageshow", (event) => {
        if (event.persisted) {
            window.location.reload();
        }
    });

    window.tasksSync = {
        scheduleSync,
        hasLeft,
        saveTheme(theme) {
            if (hasLeft()) {
                return;
            }
            try {
                window.localStorage.setItem(theme_key, theme);
                scheduleSync();
            } catch (error) {
                // Sem espaço: o tema vale aqui, só não acompanha a conta.
            }
        },
        logout,
        markTemporary,
        leaveAccount
    };
})();
