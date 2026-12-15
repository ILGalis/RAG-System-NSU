
(() => {
    "use strict";

    const $ = (id) => document.getElementById(id);
    let currentUser = null;
    let courses = [];
    let loading = false;
    let loaded = false;

    function redirectToLogin() {
        for (const key of [
            "access_token", "token_type", "user_id", "user_role",
            "user_email", "user_first_name", "user_last_name"
        ]) {
            localStorage.removeItem(key);
        }
        window.location.href = "login.html";
    }

    async function apiGet(path) {
        const token = localStorage.getItem("access_token");
        if (!token) {
            redirectToLogin();
            throw new Error("Требуется авторизация.");
        }
        const response = await fetch(path, {
            headers: { Authorization: `Bearer ${token}` }
        });
        if (response.status === 401) {
            redirectToLogin();
            throw new Error("Сессия истекла.");
        }
        const data = await response.json().catch(() => null);
        if (!response.ok) {
            throw new Error(data?.error?.message ||
                (typeof data?.detail === "string" ? data.detail : null) ||
                "Не удалось загрузить данные.");
        }
        if (data === null) throw new Error("Некорректный ответ сервера.");
        return data;
    }

    function ownerName(course) {
        return [course.owner?.first_name, course.owner?.last_name]
            .filter(Boolean).join(" ").trim();
    }

    function normalize(value) {
        return String(value ?? "").trim().toLocaleLowerCase("ru-RU")
            .replaceAll("ё", "е");
    }

    function matchesSearch(course, query) {
        const fields = [course.name, course.faculty];
        fields.push(course.owner_id === currentUser.id ? "Ваш курс" : ownerName(course));
        const text = fields.map(normalize).join(" ");
        return normalize(query).split(/\s+/).every((word) => text.includes(word));
    }

    function createCourseCard(course) {
        const card = document.createElement("a");
        card.className = "course-card";
        card.href = `course/chat.html?space_id=${encodeURIComponent(course.id)}`;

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
        card.append(header);

        const owned = course.owner_id === currentUser.id;
        const name = owned ? "Ваш курс" : ownerName(course);
        if (name) {
            const meta = document.createElement("div");
            meta.className = "course-card-meta";
            const owner = document.createElement("span");
            owner.className = owned ? "own-course-label" : "course-owner-name";
            owner.textContent = name;
            meta.append(owner);
            card.append(meta);
        }
        return card;
    }

    function render() {
        const grid = $("courses-grid");
        const empty = $("courses-empty");
        grid.replaceChildren();
        empty.hidden = true;
        $("courses-results").setAttribute("aria-busy", String(loading));
        $("courses-status").textContent = loading ? "Загрузка курсов…" : "";
        if (!loaded || loading) return;

        const query = $("course-search").value.trim();
        const filtered = courses.filter((course) => matchesSearch(course, query));
        grid.replaceChildren(...filtered.map(createCourseCard));
        if (filtered.length) return;

        empty.hidden = false;
        $("empty-title").textContent = query ? "Курсы не найдены" : "Пока нет публичных курсов";
        $("empty-description").textContent = query
            ? "Попробуйте изменить поисковый запрос."
            : "Публичные курсы появятся здесь после их создания.";
    }

    function showError(message) {
        $("courses-error-message").textContent = message;
        $("courses-error").hidden = !message;
    }

    async function loadCourses() {
        if (loading) return;
        loading = true;
        loaded = false;
        showError("");
        render();
        try {
            const [user, data] = await Promise.all([apiGet("/auth/me"), apiGet("/spaces")]);
            if (!Number.isInteger(user?.id) || !Array.isArray(data)) {
                throw new Error("Сервер вернул некорректные данные о курсах или пользователе.");
            }
            currentUser = user;
            for (const field of ["id", "role", "email", "first_name", "last_name"]) {
                localStorage.setItem(`user_${field}`, String(user[field] ?? ""));
            }
            courses = [...new Map(data.filter((course) => course.access_mode === "public")
                .map((course) => [course.id, course])).values()];
            loaded = true;
        } catch (error) {
            showError(error.message || "Не удалось загрузить курсы.");
        } finally {
            loading = false;
            render();
        }
    }

    document.addEventListener("DOMContentLoaded", () => {
        $("course-search").addEventListener("input", render);
        $("courses-retry").addEventListener("click", loadCourses);
        loadCourses();
    });
})();
