(() => {
    "use strict";

    const $ = id => document.getElementById(id);

    let course = null;
    let currentUser = null;
    let busy = false;

    function isOwner() {
        return course !== null &&
            currentUser !== null &&
            course.owner_id === currentUser.id;
    }

    async function request(path, options = {}) {
        const token = getAccessToken();

        if (!token) {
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
            clearAuthData();
            window.location.replace("../login.html");
            throw new Error("Сессия истекла.");
        }

        if (response.status === 204) {
            return null;
        }

        const data = await readCourseResponse(response);

        if (!response.ok) {
            throw new Error(
                getCourseErrorMessage(
                    data,
                    "Не удалось выполнить запрос."
                )
            );
        }

        return data;
    }

    function showError(message = "") {
        $("settings-error").textContent = message;
        $("settings-error").hidden = !message;
    }

    function showFieldError(field, message = "") {
        const input = $(`settings-${field}`);
        const error = $(`settings-${field}-error`);

        error.textContent = message;
        error.hidden = !message;

        input.setAttribute(
            "aria-invalid",
            String(Boolean(message))
        );
    }

    function setBusy(value, message = "") {
        busy = value;

        $("course-settings-dialog")
            .querySelectorAll("button, input")
            .forEach(element => {
                element.disabled = value;
            });

        $("settings-status").textContent = message;
        $("settings-status").hidden = !value;

        $("settings-save").textContent =
            value && message === "Сохранение изменений…"
                ? "Сохранение…"
                : "Сохранить изменения";
    }

    function resetConfirmation() {
        $("settings-delete-confirmation").hidden = true;
        $("settings-delete").hidden = false;
    }

    function openSettings() {
        if (!isOwner() || busy) return;

        $("settings-name").value = course.name;
        $("settings-faculty").value = course.faculty || "";

        $("settings-access-value").textContent =
            getAccessLabel(course.access_mode);

        showError();
        showFieldError("name");
        showFieldError("faculty");
        resetConfirmation();

        $("course-settings-dialog").showModal();
    }

    async function saveSettings(event) {
        event.preventDefault();

        if (!isOwner() || busy) return;

        const name = $("settings-name").value.trim();
        const faculty = $("settings-faculty").value.trim();

        showError();
        showFieldError("name");
        showFieldError("faculty");

        if (!name) {
            showFieldError("name", "Введите название курса.");
            $("settings-name").focus();
            return;
        }

        if (name.length > 200) {
            showFieldError(
                "name",
                "Название не должно превышать 200 символов."
            );
            return;
        }

        if (faculty.length > 200) {
            showFieldError(
                "faculty",
                "Название факультета не должно превышать 200 символов."
            );
            return;
        }

        if (
            name === course.name &&
            faculty === (course.faculty || "")
        ) {
            $("course-settings-dialog").close();
            return;
        }

        resetConfirmation();
        setBusy(true, "Сохранение изменений…");

        try {
            const updated = await request(
                `/spaces/${encodeURIComponent(course.id)}`,
                {
                    method: "PATCH",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({ name, faculty })
                }
            );

            if (
                updated?.id !== course.id ||
                typeof updated.name !== "string"
            ) {
                throw new Error(
                    "Не удалось подтвердить сохранение. Обновите страницу."
                );
            }

            course = updated;

            renderCourseInfo(course);

            $("course-settings-dialog").close();

        } catch (error) {
            showError(error.message);

        } finally {
            setBusy(false);
        }
    }

    async function deleteCourse() {
        if (!isOwner() || busy) return;

        showError();
        setBusy(true, "Удаление курса…");

        try {
            await request(
                `/spaces/${encodeURIComponent(course.id)}`,
                { method: "DELETE" }
            );

            window.location.replace("../my-courses.html");

        } catch (error) {
            showError(error.message);
            setBusy(false);
        }
    }

    function initSettings() {
        const toolbar = document.querySelector(
            ".course-workspace-toolbar"
        );

        if (!toolbar) return;

        const button = document.createElement("button");

        button.id = "course-settings-button";
        button.type = "button";
        button.className = "course-settings-button";
        button.hidden = true;

        button.innerHTML = `
            <svg viewBox="0 0 24 24"
                 fill="none"
                 stroke="currentColor"
                 stroke-width="1.7"
                 stroke-linecap="round"
                 stroke-linejoin="round"
                 aria-hidden="true">

                <path d="M12.22 2h-.44
                         a2 2 0 0 0-2 2v.18
                         a2 2 0 0 1-1 1.73l-.43.25
                         a2 2 0 0 1-2 0l-.15-.08
                         a2 2 0 0 0-2.73.73l-.22.38
                         a2 2 0 0 0 .73 2.73l.15.09
                         a2 2 0 0 1 1 1.74v.5
                         a2 2 0 0 1-1 1.74l-.15.09
                         a2 2 0 0 0-.73 2.73l.22.38
                         a2 2 0 0 0 2.73.73l.15-.08
                         a2 2 0 0 1 2 0l.43.25
                         a2 2 0 0 1 1 1.73V20
                         a2 2 0 0 0 2 2h.44
                         a2 2 0 0 0 2-2v-.18
                         a2 2 0 0 1 1-1.73l.43-.25
                         a2 2 0 0 1 2 0l.15.08
                         a2 2 0 0 0 2.73-.73l.22-.38
                         a2 2 0 0 0-.73-2.73l-.15-.09
                         a2 2 0 0 1-1-1.74v-.5
                         a2 2 0 0 1 1-1.74l.15-.09
                         a2 2 0 0 0 .73-2.73l-.22-.38
                         a2 2 0 0 0-2.73-.73l-.15.08
                         a2 2 0 0 1-2 0l-.43-.25
                         a2 2 0 0 1-1-1.73V4
                         a2 2 0 0 0-2-2z"/>

                <circle cx="12" cy="12" r="3"/>
            </svg>

            <span>Настройки</span>
        `;

        toolbar.append(button);

        const dialog = document.createElement("dialog");

        dialog.id = "course-settings-dialog";
        dialog.className = "course-settings-dialog";

        dialog.setAttribute(
            "aria-labelledby",
            "settings-title"
        );

        dialog.innerHTML = `
            <header class="settings-header">
                <h2 id="settings-title">Настройки курса</h2>

                <button id="settings-close"
                        type="button"
                        class="settings-close"
                        aria-label="Закрыть">×</button>
            </header>

            <form id="settings-form" novalidate>
                <fieldset id="settings-fields">

                    <div class="form-field">
                        <label for="settings-name">
                            Название курса
                        </label>

                        <input id="settings-name"
                               type="text"
                               maxlength="200"
                               autocomplete="off"
                               aria-describedby="settings-name-error"
                               required>

                        <p id="settings-name-error"
                           class="form-error"
                           role="alert"
                           hidden></p>
                    </div>

                    <div class="form-field">
                        <label for="settings-faculty">
                            Факультет
                            <span class="settings-optional">
                                (необязательно)
                            </span>
                        </label>

                        <input id="settings-faculty"
                               type="text"
                               maxlength="200"
                               aria-describedby="settings-faculty-error"
                               autocomplete="off">

                        <p id="settings-faculty-error"
                           class="form-error"
                           role="alert"
                           hidden></p>
                    </div>

                    <div class="settings-access-info">
                        <span class="settings-label">
                            Тип курса
                        </span>

                        <strong id="settings-access-value"></strong>

                        <p>
                            Режим доступа определяется при создании
                            курса и не может быть изменён.
                        </p>
                    </div>

                </fieldset>

                <div class="settings-actions">

                    <button id="settings-cancel"
                            type="button"
                            class="settings-secondary">
                        Отмена
                    </button>

                    <button id="settings-save"
                            type="submit"
                            class="settings-primary">
                        Сохранить изменения
                    </button>

                </div>
            </form>

            <section class="settings-danger-zone">
                <h3>Удаление курса</h3>

                <p>
                    Курс и его материалы будут удалены.
                    Отменить это действие невозможно.
                </p>

                <button id="settings-delete"
                        type="button"
                        class="settings-danger">
                    Удалить курс
                </button>

                <div id="settings-delete-confirmation"
                     class="settings-delete-confirmation"
                     hidden>

                    <strong>
                        Вы уверены, что хотите удалить курс?
                    </strong>

                    <div class="settings-actions">

                        <button id="settings-cancel-delete"
                                type="button"
                                class="settings-secondary">
                            Отмена
                        </button>

                        <button id="settings-confirm-delete"
                                type="button"
                                class="settings-danger-solid">
                            Удалить курс
                        </button>

                    </div>
                </div>
            </section>

            <p id="settings-error"
               class="form-error settings-error"
               role="alert"
               hidden></p>

            <p id="settings-status"
               class="settings-status"
               role="status"
               hidden></p>
        `;

        document.body.append(dialog);

        button.addEventListener("click", openSettings);

        $("settings-form").addEventListener(
            "submit",
            saveSettings
        );

        for (const id of ["settings-close", "settings-cancel"]) {
            $(id).addEventListener("click", () => {
                if (!busy) dialog.close();
            });
        }

        dialog.addEventListener("cancel", event => {
            if (busy) event.preventDefault();
        });

        $("settings-name").addEventListener("input", () => {
            if ($("settings-name").value.trim()) {
                showFieldError("name");
            }
        });

        $("settings-faculty").addEventListener("input", () => {
            showFieldError("faculty");
        });

        $("settings-delete").addEventListener("click", () => {
            showError();

            $("settings-delete").hidden = true;
            $("settings-delete-confirmation").hidden = false;

            $("settings-cancel-delete").focus();
        });

        $("settings-cancel-delete").addEventListener(
            "click",
            resetConfirmation
        );

        $("settings-confirm-delete").addEventListener(
            "click",
            deleteCourse
        );
    }

    document.addEventListener("course:loaded", async event => {
        course = event.detail;

        const button = $("course-settings-button");

        if (!button) return;

        button.hidden = true;

        if (course.owner_id !== getCurrentUserId()) return;

        try {
            currentUser = await request("/auth/me");

            button.hidden = !isOwner();

        } catch {
            currentUser = null;
        }
    });

    initSettings();
})();
