
(() => {
    "use strict";

    const $ = id => document.getElementById(id);

    const state = {
        course: null,
        user: null,
        members: [],
        invitations: [],
        loading: false,
        mutating: false,
        authorized: false,
        membersLoaded: false,
        invitationsLoaded: false,
        confirmation: null,
        invitationGeneration: 0,
        leaving: false,
        expiryTimer: null
    };

    async function request(path, options = {}) {
        const token = getAccessToken();

        if (!token) {
            clearInvitationCode();
            window.location.replace("../login.html");

            throw new Error("Требуется авторизация.");
        }

        let response;

        try {
            response = await fetch(path, {
                ...options,
                cache: "no-store",
                headers: {
                    ...options.headers,
                    Authorization: `Bearer ${token}`
                }
            });
        } catch {
            throw new Error(
                "Не удалось подключиться к серверу."
            );
        }

        if (response.status === 401) {
            clearInvitationCode();
            clearAuthData();

            window.location.replace("../login.html");

            throw new Error("Сессия истекла.");
        }

        if (response.status === 403) {
            denyAccess();

            throw new Error("Недостаточно прав доступа.");
        }

        if (!response.ok) {
            // Не отображаем необработанное тело ответа:
            // серверная ошибка может содержать лишние данные.
            if (response.status === 404) {
                throw new Error(
                    "Запрашиваемый объект не найден."
                );
            }

            if (response.status === 409) {
                throw new Error(
                    "Состояние объекта изменилось. Обновите страницу."
                );
            }

            if (response.status === 429) {
                throw new Error(
                    "Слишком много запросов. Повторите попытку позднее."
                );
            }

            throw new Error(
                "Не удалось выполнить запрос."
            );
        }

        if (response.status === 204) {
            return null;
        }

        const text = await response.text();

        if (!text) return null;

        try {
            return JSON.parse(text);
        } catch {
            throw new Error(
                "Сервер вернул некорректный ответ."
            );
        }
    }

    function isOwner() {
        return state.authorized &&
            state.course !== null &&
            state.user !== null &&
            state.course.owner_id === state.user.id;
    }

    function coursePath() {
        return `/spaces/${encodeURIComponent(state.course.id)}`;
    }

    function denyAccess() {
        state.authorized = false;
        state.members = [];
        state.invitations = [];

        clearInvitationCode();

        state.invitationGeneration++;

        clearTimeout(state.expiryTimer);

        $("members-list").replaceChildren();
        $("invitations-list").replaceChildren();

        $("members-content").hidden = true;
        $("members-tab")?.remove();

        const settings = $("course-settings-dialog");

        if (settings?.open) settings.close();

        const settingsButton = $("course-settings-button");

        if (settingsButton) settingsButton.hidden = true;

        for (const id of [
            "invitation-dialog",
            "members-confirm-dialog"
        ]) {
            if ($(id).open) $(id).close();
        }

        $("members-access-status").hidden = false;
        $("members-access-status").textContent =
            "Управление участниками доступно только владельцу курса.";
    }

    function memberName(member) {
        return [
            member.first_name ?? member.user?.first_name,
            member.last_name ?? member.user?.last_name
        ].filter(Boolean).join(" ").trim() ||
            member.email ||
            member.user?.email ||
            "Участник курса";
    }

    function formatDate(value) {
        const date = new Date(value);

        if (!value || Number.isNaN(date.getTime())) {
            return "Срок действия неизвестен";
        }

        return date.toLocaleString("ru-RU", {
            day: "numeric",
            month: "long",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit"
        });
    }

    function activeInvitations() {
        const now = Date.now();

        return state.invitations
            .filter(invitation => {
                const expiration = Date.parse(
                    invitation.expires_at
                );

                return invitation.status === "active" &&
                    Number.isFinite(expiration) &&
                    expiration > now;
            })
            .sort((a, b) =>
                Date.parse(a.expires_at) -
                Date.parse(b.expires_at)
            );
    }

    function textElement(tag, text, className = "") {
        const element = document.createElement(tag);

        element.textContent = text;

        if (className) {
            element.className = className;
        }

        return element;
    }

    function actionButton(text, handler, label) {
        const button = document.createElement("button");

        button.type = "button";
        button.className = "members-danger-action";
        button.textContent = text;
        button.disabled = state.loading || state.mutating;

        button.setAttribute("aria-label", label);

        button.addEventListener("click", handler);

        return button;
    }

    function showPageError(message = "") {
        $("members-page-error-message").textContent = message;
        $("members-page-error").hidden = !message;
    }

    function showInvitationError(message = "") {
        $("invitation-error").textContent = message;
        $("invitation-error").hidden = !message;
    }

    function showConfirmationError(message = "") {
        $("members-confirm-error").textContent = message;
        $("members-confirm-error").hidden = !message;
    }

    function updateControls() {
        const disabled =
            !isOwner() ||
            state.loading ||
            state.mutating;

        $("invite-member").disabled = disabled;
        $("members-retry").disabled = disabled;

        $("members-content")
            .querySelectorAll(".members-danger-action")
            .forEach(button => {
                button.disabled = disabled;
            });
    }

    function renderMembers() {
        if (!isOwner()) return;

        const list = $("members-list");

        list.replaceChildren();

        const members = [...state.members].sort((a, b) =>
            Number(b.user_id === state.course.owner_id) -
            Number(a.user_id === state.course.owner_id)
        );

        $("members-count").textContent = state.membersLoaded
            ? `· ${members.length}`
            : "";

        $("members-empty").hidden =
            !state.membersLoaded || members.length !== 0;

        for (const member of members) {
            const owner =
                member.user_id === state.course.owner_id;

            const name = memberName(member);

            const row = document.createElement("div");
            row.className = "members-row";

            const info = document.createElement("div");
            info.className = "members-row-info";

            info.append(
                textElement("strong", name),
                textElement(
                    "span",
                    owner ? "Владелец" : "Участник",
                    owner ? "members-owner" : "members-muted"
                )
            );

            row.append(info);

            if (!owner && member.user_id != null) {
                row.append(
                    actionButton(
                        "Удалить",
                        () => openConfirmation({
                            type: "member",
                            id: member.user_id,
                            name
                        }),
                        `Удалить участника ${name}`
                    )
                );
            }

            list.append(row);
        }
    }

    function renderInvitations() {
        if (!isOwner()) return;

        const list = $("invitations-list");

        list.replaceChildren();

        const invitations = activeInvitations();

        $("invitations-empty").hidden =
            !state.invitationsLoaded ||
            invitations.length !== 0;

        for (const invitation of invitations) {
            const row = document.createElement("div");
            row.className = "members-row";

            const info = document.createElement("div");
            info.className = "members-row-info";

            const expiration = formatDate(
                invitation.expires_at
            );

            info.append(
                textElement(
                    "strong",
                    "Код приглашения"
                ),
                textElement(
                    "span",
                    `Действует до ${expiration}`,
                    "members-muted"
                )
            );

            row.append(info);

            row.append(
                actionButton(
                    "Отозвать",
                    () => openConfirmation({
                        type: "invitation",
                        id: invitation.id,
                        expiresAt: invitation.expires_at
                    }),
                    `Отозвать код со сроком действия до ${expiration}`
                )
            );

            list.append(row);
        }

        scheduleExpiration();
    }

    function scheduleExpiration() {
        clearTimeout(state.expiryTimer);

        if (state.leaving || !isOwner()) return;

        const next = activeInvitations()[0];

        if (!next) return;

        const delay = Date.parse(next.expires_at) -
            Date.now() + 100;

        state.expiryTimer = setTimeout(
            renderInvitations,
            Math.max(100, Math.min(delay, 60000))
        );
    }

    async function refreshLists() {
        if (!isOwner() || state.leaving) return;

        const results = await Promise.allSettled([
            request(`${coursePath()}/members`),
            request(`${coursePath()}/invitations`)
        ]);

        if (!isOwner() || state.leaving) return;

        const errors = [];

        const members = results[0];
        const invitations = results[1];

        if (
            members.status === "fulfilled" &&
            Array.isArray(members.value)
        ) {
            state.members = members.value;
            state.membersLoaded = true;
        } else {
            state.members = [];
            state.membersLoaded = false;

            errors.push("Не удалось загрузить участников.");
        }

        if (
            invitations.status === "fulfilled" &&
            Array.isArray(invitations.value)
        ) {
            // Сохраняем только необходимые метаданные.
            // Секретный код и его хеш в состояние не попадают.
            state.invitations = invitations.value.map(item => ({
                id: item.id,
                status: item.status,
                expires_at: item.expires_at
            }));

            state.invitationsLoaded = true;
        } else {
            state.invitations = [];
            state.invitationsLoaded = false;

            errors.push("Не удалось загрузить приглашения.");
        }

        renderMembers();
        renderInvitations();

        showPageError(errors.join(" "));
    }

    async function loadLists() {
        if (
            !isOwner() ||
            state.loading ||
            state.mutating
        ) return;

        state.loading = true;

        showPageError();
        updateControls();

        $("members-loading").hidden = false;
        $("invitations-loading").hidden = false;

        try {
            await refreshLists();

        } finally {
            state.loading = false;

            $("members-loading").hidden = true;
            $("invitations-loading").hidden = true;

            updateControls();
        }
    }

    function clearInvitationCode() {
        const input = $("created-invitation-code");

        input.value = "";
        input.defaultValue = "";
        input.removeAttribute("value");

        $("invitation-expiration").textContent = "";
        $("invitation-copy").textContent = "Копировать";

        $("invitation-result").hidden = true;
        $("invitation-form").hidden = false;

        $("invitation-title").textContent =
            "Пригласить участника";
    }

    function closeInvitation() {
        if (state.mutating) return;

        state.invitationGeneration++;

        clearInvitationCode();

        $("invitation-dialog").close();
    }

    function openInvitation() {
        if (
            !isOwner() ||
            state.loading ||
            state.mutating
        ) return;

        state.invitationGeneration++;

        clearInvitationCode();
        showInvitationError();

        $("invitation-ttl").value = "24";

        $("invitation-dialog").showModal();
    }

    function setInvitationBusy(value) {
        $("invitation-dialog")
            .querySelectorAll("button, select")
            .forEach(element => {
                element.disabled = value;
            });

        $("invitation-status").hidden = !value;

        $("invitation-status").textContent = value
            ? "Создание приглашения…"
            : "";

        $("invitation-create").textContent = value
            ? "Создание…"
            : "Создать приглашение";
    }

    async function createInvitation(event) {
        event.preventDefault();

        if (
            !isOwner() ||
            state.loading ||
            state.mutating ||
            !$("invitation-result").hidden
        ) return;

        const ttl = Number($("invitation-ttl").value);

        if (![1, 24, 72, 168].includes(ttl)) {
            showInvitationError(
                "Выберите корректный срок действия."
            );
            return;
        }

        const generation = state.invitationGeneration;

        state.mutating = true;

        showInvitationError();
        setInvitationBusy(true);
        updateControls();

        try {
            let result = await request(
                `${coursePath()}/invitations`,
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        ttl_hours: ttl
                    })
                }
            );

            if (
                state.leaving ||
                !isOwner() ||
                generation !== state.invitationGeneration ||
                !$("invitation-dialog").open
            ) {
                result = null;
                return;
            }

            if (
                typeof result?.code !== "string" ||
                !result.code
            ) {
                throw new Error(
                    "Сервер не вернул код приглашения."
                );
            }

            // Код существует только в ответе и поле диалога.
            // Не сохраняем его в постоянное состояние.
            $("created-invitation-code").value = result.code;

            $("invitation-expiration").textContent =
                `Действует до ${formatDate(result.expires_at)}. Одноразовый код.`;

            result = null;

            $("invitation-title").textContent =
                "Приглашение создано";

            $("invitation-form").hidden = true;
            $("invitation-result").hidden = false;

            await refreshLists();

        } catch {
            if (
                !state.leaving &&
                isOwner() &&
                $("invitation-dialog").open
            ) {
                showInvitationError(
                    "Не удалось подтвердить создание приглашения. Проверьте список активных приглашений перед повторной попыткой."
                );

                await refreshLists();
            }

        } finally {
            state.mutating = false;

            setInvitationBusy(false);
            updateControls();
        }
    }

    async function copyInvitation() {
        const input = $("created-invitation-code");

        if (
            !isOwner() ||
            state.mutating ||
            !input.value ||
            !$("invitation-dialog").open
        ) return;

        const generation = state.invitationGeneration;

        try {
            await navigator.clipboard.writeText(input.value);

            if (
                generation === state.invitationGeneration &&
                $("invitation-dialog").open
            ) {
                $("invitation-copy").textContent =
                    "Скопировано";
            }

        } catch {
            if (!$("invitation-dialog").open) return;

            input.focus();
            input.select();

            $("invitation-copy").textContent =
                "Нажмите Ctrl+C";
        }
    }

    function openConfirmation(action) {
        if (
            !isOwner() ||
            state.loading ||
            state.mutating ||
            action.id == null
        ) return;

        if (
            action.type === "member" &&
            action.id === state.course.owner_id
        ) return;

        state.confirmation = action;

        const member = action.type === "member";

        $("members-confirm-title").textContent = member
            ? "Удаление участника"
            : "Отзыв приглашения";

        $("members-confirm-text").textContent = member
            ? `Удалить участника ${action.name} из курса?`
            : `Отозвать код приглашения, действующий до ${formatDate(action.expiresAt)}? Вступить по нему больше не получится.`;

        $("members-confirm-submit").textContent = member
            ? "Удалить"
            : "Отозвать";

        showConfirmationError();

        $("members-confirm-dialog").showModal();
        $("members-confirm-cancel").focus();
    }

    function closeConfirmation() {
        if (state.mutating) return;

        state.confirmation = null;

        $("members-confirm-dialog").close();
    }

    async function confirmAction() {
        if (
            !isOwner() ||
            state.loading ||
            state.mutating ||
            !state.confirmation
        ) return;

        const action = state.confirmation;

        if (
            action.type === "member" &&
            action.id === state.course.owner_id
        ) return;

        state.mutating = true;

        showConfirmationError();
        updateControls();

        const dialog = $("members-confirm-dialog");

        dialog.querySelectorAll("button")
            .forEach(button => {
                button.disabled = true;
            });

        $("members-confirm-submit").textContent =
            "Выполнение…";

        try {
            const endpoint = action.type === "member"
                ? "members"
                : "invitations";

            await request(
                `${coursePath()}/${endpoint}/${encodeURIComponent(action.id)}`,
                { method: "DELETE" }
            );

            state.confirmation = null;

            dialog.close();

            await refreshLists();

        } catch (error) {
            if (dialog.open && isOwner()) {
                showConfirmationError(error.message);
            }

        } finally {
            state.mutating = false;

            dialog.querySelectorAll("button")
                .forEach(button => {
                    button.disabled = false;
                });

            $("members-confirm-submit").textContent =
                action.type === "member"
                    ? "Удалить"
                    : "Отозвать";

            updateControls();
        }
    }

    async function initialize(course) {
        state.course = course;

        try {
            state.user = await request("/auth/me");

            state.authorized =
                state.user?.id === course.owner_id;

            if (!isOwner()) {
                denyAccess();
                return;
            }

            $("members-access-status").hidden = true;
            $("members-content").hidden = false;

            await loadLists();

        } catch {
            if (state.authorized) return;

            $("members-access-status").textContent =
                "Не удалось проверить права доступа. Обновите страницу.";
        }
    }

    $("invite-member").addEventListener(
        "click",
        openInvitation
    );

    $("members-retry").addEventListener(
        "click",
        loadLists
    );

    $("invitation-form").addEventListener(
        "submit",
        createInvitation
    );

    $("invitation-copy").addEventListener(
        "click",
        copyInvitation
    );

    for (const id of [
        "invitation-close",
        "invitation-cancel",
        "invitation-done"
    ]) {
        $(id).addEventListener("click", closeInvitation);
    }

    $("invitation-dialog").addEventListener(
        "cancel",
        event => {
            event.preventDefault();
            closeInvitation();
        }
    );

    $("invitation-dialog").addEventListener("close", () => {
        state.invitationGeneration++;
        clearInvitationCode();
    });

    for (const id of [
        "members-confirm-close",
        "members-confirm-cancel"
    ]) {
        $(id).addEventListener(
            "click",
            closeConfirmation
        );
    }

    $("members-confirm-submit").addEventListener(
        "click",
        confirmAction
    );

    $("members-confirm-dialog").addEventListener(
        "cancel",
        event => {
            event.preventDefault();
            closeConfirmation();
        }
    );

    $("members-confirm-dialog").addEventListener(
        "close",
        () => {
            state.confirmation = null;
        }
    );

    document.addEventListener(
        "course:loaded",
        event => initialize(event.detail)
    );

    // При уходе со страницы удаляем отображаемый секрет.
    // Поздний ответ API не сможет восстановить его в поле.
    window.addEventListener("pagehide", () => {
        state.leaving = true;
        state.invitationGeneration++;

        clearInvitationCode();
        clearTimeout(state.expiryTimer);

        if ($("invitation-dialog").open) {
            $("invitation-dialog").close();
        }
    });

    // При восстановлении страницы из кеша навигации
    // повторно проверяем права и актуальность данных.
    window.addEventListener("pageshow", event => {
        if (event.persisted) {
            window.location.reload();
        }
    });

    // Когда пользователь возвращается на вкладку,
    // проверяем, не были ли использованы приглашения.
    document.addEventListener("visibilitychange", () => {
        if (
            document.visibilityState === "visible" &&
            !state.leaving &&
            isOwner() &&
            !state.mutating &&
            !$("invitation-dialog").open &&
            !$("members-confirm-dialog").open
        ) {
            loadLists();
        }
    });
})();
