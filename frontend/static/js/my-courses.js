
(() => {
    "use strict";

    const $ = id => document.getElementById(id);

    const state = {
        activeTab: new URLSearchParams(location.search).get("tab") === "joined" ? "joined" : "owned",
        owned: [],
        joined: [],
        loading: false,
        loaded: false,
        membershipIncomplete: false,
        userId: null,
        joining: false,
        notice: "",
        leaving: false
    };

    function clearInvitationInput() {
        const input = $("invitation-code");

        input.value = "";
        input.defaultValue = "";
        input.removeAttribute("value");
    }

    const request = NsuApi.request;

    function isOwner(course, userId) {
        return course.owner_id === userId;
    }

    function ownerName(course) {
        return [
            course.owner?.first_name,
            course.owner?.last_name
        ].filter(Boolean).join(" ").trim();
    }

    function normalize(value) {
        return String(value ?? "")
            .trim()
            .toLocaleLowerCase("ru-RU")
            .replaceAll("ё", "е");
    }

    function matchesSearch(course, query, userId) {
        const fields = [course.name, course.faculty];

        if (!isOwner(course, userId)) {
            fields.push(ownerName(course));
        }

        const text = fields.map(normalize).join(" ");

        return normalize(query)
            .split(/\s+/)
            .every(word => text.includes(word));
    }

    function createCourseCard(course, userId) {
        const card = document.createElement("a");

        card.className = "course-card";

        card.href =
            `course/chat.html?space_id=${encodeURIComponent(course.id)}&from=my-courses`;

        const header = document.createElement("div");
        header.className = "course-card-header";

        const title = document.createElement("h2");
        title.textContent = course.name;

        header.append(title);

        if (course.faculty?.trim()) {
            const faculty = document.createElement("p");

            faculty.className = "course-faculty";
            faculty.textContent = course.faculty;

            header.append(faculty);
        }

        if (!isOwner(course, userId)) {
            const name = ownerName(course);

            if (name) {
                const owner = document.createElement("p");

                owner.className = "course-owner-name";
                owner.textContent = name;

                header.append(owner);
            }
        }

        const meta = document.createElement("div");
        meta.className = "course-card-meta";

        const access = document.createElement("span");
        access.className = "course-access";

        if (course.access_mode === "public") {
            access.classList.add("public");
            access.textContent = "Публичный курс";
        } else if (course.access_mode === "private") {
            access.textContent = "Приватный курс";
        } else {
            access.textContent = "Тип доступа неизвестен";
        }

        meta.append(access);
        card.append(header, meta);

        return card;
    }

    async function findJoined(other, userId) {
        // Чужой приватный курс виден только участнику.
        const joinedIds = new Set(other
            .filter(course => course.access_mode === "private")
            .map(course => course.id));

        // У публичного курса видимость сама по себе не подтверждает участие.
        const publicCourses = other.filter(course => course.access_mode === "public");
        let incomplete = false;
        let next = 0;
        let stopped = false;

        async function checkMembership() {
            while (next < publicCourses.length && !state.leaving && !stopped) {
                const course = publicCourses[next++];
                const controller = new AbortController();
                const timeout = setTimeout(() => controller.abort(), 12000);
                try {
                    const members = await request(
                        "/spaces/" + encodeURIComponent(course.id) + "/members",
                        { signal: controller.signal }
                    );
                    if (!Array.isArray(members)) throw new Error();
                    if (members.some(m => m.user_id === userId)) joinedIds.add(course.id);
                } catch (error) {
                    // API закрывает состав курса для гостей. Ошибки сети не равны отсутствию членства.
                    if (error.status === 403 && error.code === "access_denied") continue;
                    incomplete = true;
                    if ([401, 429].includes(error.status) || error.uncertain || controller.signal.aborted) {
                        stopped = true;
                    }
                } finally {
                    clearTimeout(timeout);
                }
            }
        }

        // Не более трёх одновременных запросов к спискам участников.
        const count = Math.min(3, publicCourses.length);
        await Promise.all(Array.from({ length: count }, checkMembership));

        return {
            joined: other.filter(
                course => joinedIds.has(course.id)
            ),
            incomplete
        };
    }

    function showError(message = "") {
        $("courses-error-message").textContent = message;
        $("courses-error").hidden = !message;
    }

    function renderCounts() {
        const owned = $("owned-count");
        const joined = $("joined-count");
        const complete = state.loaded && !state.loading && !state.membershipIncomplete;

        // Сохраняем место под число, пока сервер не подтвердил результат.
        owned.textContent = state.loaded ? String(state.owned.length) : "";
        owned.style.visibility = state.loaded ? "visible" : "hidden";
        joined.textContent = complete ? String(state.joined.length) : "";
        joined.style.visibility = complete ? "visible" : "hidden";
    }

    function render() {
        if (state.leaving) return;

        const owned = state.activeTab === "owned";

        $("create-course").hidden = !owned;
        $("join-course").hidden = owned;

        $("join-course").disabled =
            state.loading ||
            state.joining ||
            state.userId === null;

        $("my-search-wrapper").hidden = !owned;

        document.querySelectorAll(".my-courses-tab")
            .forEach(tab => {
                const active =
                    tab.dataset.tab === state.activeTab;

                tab.classList.toggle("active", active);

                tab.setAttribute(
                    "aria-pressed",
                    String(active)
                );
            });

        renderCounts();
        const waiting = state.loading && (!state.loaded || !owned);
        $("my-courses-results").setAttribute("aria-busy", String(waiting));

        const grid = $("my-courses-grid");
        const empty = $("my-courses-empty");

        grid.replaceChildren();

        empty.hidden = true;

        $("courses-status").textContent = waiting
            ? "Загрузка курсов…"
            : state.notice;

        if (waiting || !state.loaded) return;

        const query = owned
            ? $("my-course-search").value.trim()
            : "";

        const courses = state[state.activeTab].filter(
            course => matchesSearch(
                course,
                query,
                state.userId
            )
        );

        grid.replaceChildren(
            ...courses.map(
                course => createCourseCard(
                    course,
                    state.userId
                )
            )
        );

        if (
            courses.length ||
            (!owned && state.membershipIncomplete)
        ) return;

        empty.hidden = false;

        $("browse-courses").hidden = owned;

        if (query) {
            $("empty-title").textContent =
                "Курсы не найдены";

            $("empty-description").textContent =
                "Попробуйте изменить поисковый запрос.";

        } else if (owned) {
            $("empty-title").textContent =
                "У вас пока нет своих курсов";

            $("empty-description").textContent =
                "Созданные вами курсы появятся здесь.";

        } else {
            $("empty-title").textContent =
                "Вы пока не состоите в курсах";

            $("empty-description").textContent =
                "Присоединитесь к курсу по коду приглашения.";
        }
    }

    async function loadMyCourses() {
        if (state.loading || state.leaving) return;

        state.loading = true;
        state.loaded = false;
        state.membershipIncomplete = false;

        showError();
        render();

        try {
            const [user, courses] = await Promise.all([
                request("/auth/me"),
                request("/spaces")
            ]);

            if (
                !Number.isInteger(user?.id) ||
                !Array.isArray(courses)
            ) {
                throw new Error(
                    "Сервер вернул некорректные данные."
                );
            }

            if (state.leaving) return;

            for (const field of [
                "id",
                "role",
                "email",
                "first_name",
                "last_name"
            ]) {
                localStorage.setItem(
                    `user_${field}`,
                    String(user[field] ?? "")
                );
            }

            state.userId = user.id;

            const unique = [...new Map(courses.map(course => [course.id, course])).values()];
            state.owned = unique.filter(course => isOwner(course, user.id));
            state.joined = [];
            state.loaded = true;

            // Свои курсы уже известны. Их можно открыть, пока проверяется участие.
            render();
            const other = unique.filter(course => !isOwner(course, user.id));
            const result = await findJoined(other, user.id);
            if (state.leaving) return;

            state.joined = result.joined;
            state.membershipIncomplete = result.incomplete;

            if (result.incomplete) {
                showError(
                    "Не удалось проверить членство в некоторых курсах. Список «Состою» может быть неполным."
                );
            }

        } catch (error) {
            if (!state.leaving) {
                showError(
                    error.message ||
                    "Не удалось загрузить курсы."
                );
            }

        } finally {
            state.loading = false;
            if (!state.leaving) {
                // На вкладке владельца оставляем карточки и фокус на месте.
                if (state.loaded && state.activeTab === "owned") renderCounts();
                else render();
            }
        }
    }

    function showJoinError(message = "") {
        $("join-error").textContent = message;
        $("join-error").hidden = !message;
    }

    function showCodeError(message = "") {
        $("invitation-code-error").textContent = message;
        $("invitation-code-error").hidden = !message;

        $("invitation-code").setAttribute(
            "aria-invalid",
            String(Boolean(message))
        );
    }

    function setJoining(value) {
        state.joining = value;

        for (const id of [
            "invitation-code",
            "join-submit",
            "join-close",
            "join-cancel"
        ]) {
            $(id).disabled = value;
        }

        $("join-submit").textContent = value
            ? "Вступление…"
            : "Вступить";

        $("join-status").hidden = !value;

        $("join-status").textContent = value
            ? "Проверка приглашения…"
            : "";

        $("join-course-form").setAttribute(
            "aria-busy",
            String(value)
        );
    }

    function openJoinDialog() {
        if (
            state.joining ||
            state.loading ||
            state.userId === null
        ) return;

        clearInvitationInput();
        showCodeError();
        showJoinError();

        $("join-course-dialog").showModal();

        $("invitation-code").focus();
    }

    function closeJoinDialog() {
        if (state.joining) return;

        clearInvitationInput();

        $("join-course-dialog").close();
    }

    async function joinCourse(event) {
        event.preventDefault();

        if (
            state.joining ||
            state.loading ||
            state.leaving
        ) return;

        let code = $("invitation-code").value.trim();

        showCodeError();
        showJoinError();

        if (!code) {
            showCodeError("Введите код приглашения.");

            $("invitation-code").focus();
            return;
        }

        setJoining(true);

        try {
            const pending = request(
                "/invitations/accept",
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({ code })
                }
            );

            code = "";
            clearInvitationInput();

            const result = await pending;

            if (state.leaving) return;

            if (
                result?.status !== "joined" ||
                !result.space_id
            ) {
                const error = new Error(
                    "Не удалось подтвердить вступление."
                );

                error.uncertain = true;

                throw error;
            }

            $("join-course-dialog").close();

            state.activeTab = "joined";
            state.notice = "Вы успешно вступили в курс.";

            await loadMyCourses();

            if (
                state.loaded &&
                !state.joined.some(course =>
                    String(course.id) ===
                    String(result.space_id)
                )
            ) {
                showError(
                    "Вступление подтверждено сервером, но курс пока не отображается. Обновите список."
                );
            }

        } catch (error) {
            if (state.leaving) return;

            if (error.uncertain) {
                showJoinError(
                    `${error.message} Проверьте список курсов перед повторной попыткой.`
                );

                state.activeTab = "joined";

                await loadMyCourses();

            } else {
                showJoinError(error.message);
            }

        } finally {
            code = "";

            clearInvitationInput();
            setJoining(false);
            render();

            if (
                !state.leaving &&
                $("join-course-dialog").open
            ) {
                $("invitation-code").focus();
            }
        }
    }

    document.addEventListener("DOMContentLoaded", () => {
        document.querySelectorAll(".my-courses-tab")
            .forEach(tab => {
                tab.addEventListener("click", () => {
                    state.activeTab = tab.dataset.tab;
                    state.notice = "";
                    render();
                });
            });

        $("my-course-search").addEventListener(
            "input",
            render
        );

        $("courses-retry").addEventListener(
            "click",
            loadMyCourses
        );

        $("join-course").addEventListener(
            "click",
            openJoinDialog
        );

        $("join-course-form").addEventListener(
            "submit",
            joinCourse
        );

        $("invitation-code").addEventListener(
            "input",
            () => {
                showCodeError();
                showJoinError();
            }
        );

        for (const id of ["join-close", "join-cancel"]) {
            $(id).addEventListener(
                "click",
                closeJoinDialog
            );
        }

        $("join-course-dialog").addEventListener(
            "cancel",
            event => {
                event.preventDefault();
                closeJoinDialog();
            }
        );

        $("join-course-dialog").addEventListener(
            "close",
            clearInvitationInput
        );

        window.addEventListener("pagehide", () => {
            state.leaving = true;

            clearInvitationInput();

            if ($("join-course-dialog").open) {
                $("join-course-dialog").close();
            }
        });

        window.addEventListener("pageshow", event => {
            if (event.persisted) {
                window.location.reload();
            }
        });

        const notice = sessionStorage.getItem("course_notice");
        if (notice) {
            state.notice = notice;
            sessionStorage.removeItem("course_notice");
        }
        loadMyCourses();
    });
})();