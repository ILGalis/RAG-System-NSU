
(() => {
    "use strict";

    const $ = id => document.getElementById(id);

    const state = {
        user: null,
        loading: false,
        deleting: false,
        leaving: false
    };

    const roles = {
        student: "Студент",
        teacher: "Преподаватель"
    };

    function getAccessToken() {
        return localStorage.getItem("access_token");
    }

    function clearPassword() {
        const input = $("delete-account-password");

        input.value = "";
        input.defaultValue = "";
        input.removeAttribute("value");
    }

    function clearAuthData() {
        const keys = [
            "access_token",
            "token_type",
            "user_id",
            "user_role",
            "user_email",
            "user_first_name",
            "user_last_name",
            "pending_email",
            "pending_password"
        ];

        for (const key of keys) {
            localStorage.removeItem(key);
            sessionStorage.removeItem(key);
        }
    }

    function logout() {
        state.leaving = true;
        state.user = null;

        clearPassword();
        clearAuthData();

        window.location.replace("login.html");
    }

    async function request(options = {}) {
        const token = getAccessToken();

        if (!token) {
            logout();
            throw new Error("Требуется авторизация.");
        }

        let response;

        try {
            response = await fetch("/auth/me", {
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

        if (
            state.leaving ||
            token !== getAccessToken()
        ) {
            throw new Error("Сессия изменилась.");
        }

        if (response.status === 204) {
            return null;
        }

        const data = await response.json()
            .catch(() => null);

        if (response.status === 401) {
            if (
                options.method === "DELETE" &&
                data?.error?.code === "invalid_password"
            ) {
                throw new Error("Неверный пароль.");
            }

            logout();

            throw new Error("Сессия истекла.");
        }

        if (!response.ok) {
            if (response.status === 429) {
                throw new Error(
                    "Слишком много запросов. Попробуйте позднее."
                );
            }

            if (response.status === 403) {
                throw new Error(
                    "Недостаточно прав для выполнения операции."
                );
            }

            throw new Error(
                "Не удалось выполнить запрос."
            );
        }

        return data;
    }

    function showProfileError(message = "") {
        $("profile-error-message").textContent = message;

        $("profile-error").hidden = !message;
    }

    function showDeleteError(message = "") {
        $("delete-account-error").textContent = message;

        $("delete-account-error").hidden = !message;
    }

    function renderProfile(user) {
        $("profile-first-name").textContent =
            user.first_name || "—";

        $("profile-last-name").textContent =
            user.last_name || "—";

        $("profile-email").textContent =
            user.email || "—";

        $("profile-role").textContent =
            roles[user.role] || "Неизвестная роль";

        $("profile-content").hidden = false;
    }

    async function loadProfile() {
        if (
            state.loading ||
            state.deleting ||
            state.leaving
        ) return;

        state.loading = true;
        state.user = null;

        $("profile-loading").hidden = false;
        $("profile-content").hidden = true;
        $("profile-retry").disabled = true;
        $("delete-account-button").disabled = true;

        showProfileError();

        try {
            const user = await request();

            if (
                !Number.isInteger(user?.id) ||
                typeof user.email !== "string"
            ) {
                throw new Error(
                    "Сервер вернул некорректные данные профиля."
                );
            }

            if (state.leaving) return;

            state.user = user;

            renderProfile(user);

        } catch (error) {
            if (!state.leaving) {
                showProfileError(error.message);
            }

        } finally {
            state.loading = false;

            $("profile-loading").hidden = true;
            $("profile-retry").disabled = false;

            $("delete-account-button").disabled =
                !state.user || state.leaving;
        }
    }

    function setDeleting(value) {
        state.deleting = value;

        for (const id of [
            "delete-account-password",
            "delete-account-close",
            "delete-account-cancel",
            "delete-account-submit",
            "logout-button",
            "delete-account-button"
        ]) {
            $(id).disabled = value;
        }

        $("delete-account-submit").textContent =
            value
                ? "Удаление…"
                : "Удалить аккаунт";

        $("delete-account-status").hidden = !value;

        $("delete-account-form").setAttribute(
            "aria-busy",
            String(value)
        );
    }

    function openDeleteDialog() {
        if (
            !state.user ||
            state.loading ||
            state.deleting ||
            state.leaving
        ) return;

        clearPassword();
        showDeleteError();

        $("delete-account-submit").disabled = false;

        $("delete-account-dialog").showModal();

        $("delete-account-password").focus();
    }

    function closeDeleteDialog() {
        if (state.deleting) return;

        clearPassword();
        showDeleteError();

        $("delete-account-dialog").close();
    }

    async function deleteAccount(event) {
        event.preventDefault();

        if (
            !state.user ||
            state.loading ||
            state.deleting ||
            state.leaving
        ) return;

        let password = $("delete-account-password").value;

        showDeleteError();

        if (!password) {
            showDeleteError("Введите текущий пароль.");

            $("delete-account-password").focus();

            return;
        }

        setDeleting(true);

        try {
            const pending = request({
                method: "DELETE",

                headers: {
                    "Content-Type": "application/json"
                },

                body: JSON.stringify({ password })
            });

            password = "";
            clearPassword();

            const result = await pending;

            if (result !== null) {
                throw new Error(
                    "Не удалось подтвердить удаление аккаунта."
                );
            }

            if (!state.leaving) {
                logout();
            }

        } catch (error) {
            if (!state.leaving) {
                showDeleteError(error.message);
            }

        } finally {
            password = "";
            clearPassword();

            if (!state.leaving) {
                setDeleting(false);

                $("delete-account-password").focus();
            }
        }
    }

    $("logout-button").addEventListener("click", () => {
        if (!state.deleting) {
            logout();
        }
    });

    $("profile-retry").addEventListener(
        "click",
        loadProfile
    );

    $("delete-account-button").addEventListener(
        "click",
        openDeleteDialog
    );

    $("delete-account-form").addEventListener(
        "submit",
        deleteAccount
    );

    $("delete-account-password").addEventListener(
        "input",
        () => showDeleteError()
    );

    for (const id of [
        "delete-account-close",
        "delete-account-cancel"
    ]) {
        $(id).addEventListener(
            "click",
            closeDeleteDialog
        );
    }

    $("delete-account-dialog").addEventListener(
        "cancel",
        event => {
            event.preventDefault();

            closeDeleteDialog();
        }
    );

    $("delete-account-dialog").addEventListener(
        "close",
        () => {
            clearPassword();
            showDeleteError();
        }
    );

    window.addEventListener("pagehide", () => {
        state.leaving = true;

        clearPassword();

        $("profile-content").hidden = true;

        if ($("delete-account-dialog").open) {
            $("delete-account-dialog").close();
        }
    });

    window.addEventListener("pageshow", event => {
        if (event.persisted) {
            window.location.reload();
        }
    });

    window.addEventListener("storage", event => {
        if (event.key === "access_token" || event.key === null) {
            state.leaving = true;

            clearPassword();

            window.location.reload();
        }
    });

    loadProfile();
})();
