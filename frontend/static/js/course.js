function getSpaceId() {
    return new URLSearchParams(window.location.search)
        .get("space_id");
}

let courseUser = null;

function getCurrentUserId() {
    return courseUser?.id ?? null;
}

function getAccessLabel(accessMode) {
    if (accessMode === "public") {
        return "Публичный курс";
    }

    if (accessMode === "private") {
        return "Приватный курс";
    }

    return "Тип доступа неизвестен";
}

function getCourseOrigin() {
    const params = new URLSearchParams(window.location.search);
    const origin = params.get("from");

    if (origin === "courses" || origin === "my-courses") {
        return origin;
    }

    try {
        const referrer = new URL(document.referrer);

        if (referrer.origin === window.location.origin) {
            if (referrer.pathname.endsWith("/my-courses.html")) {
                return "my-courses";
            }

            if (referrer.pathname.endsWith("/courses.html")) {
                return "courses";
            }
        }
    } catch {
        return null;
    }

    return null;
}

function updateCourseLinks(spaceId, origin = getCourseOrigin()) {
    const tabs = {
        "chat-tab": "chat.html",
        "materials-tab": "materials.html",
        "members-tab": "members.html"
    };

    for (const [id, path] of Object.entries(tabs)) {
        const tab = document.getElementById(id);

        if (!tab) continue;

        const url = new URL(path, window.location.href);

        url.searchParams.set("space_id", spaceId);

        if (origin) {
            url.searchParams.set("from", origin);
        }

        tab.href = url.href;
    }
}

function canSeeMembers(course) {
    return getCurrentUserId() !== null && course.owner_id === getCurrentUserId();
}

function updateMembersTab(course) {
    const tabs = document.querySelector(".workspace-tabs");

    if (!tabs) return;

    let tab = document.getElementById("members-tab");

    if (!canSeeMembers(course)) {
        tab?.remove();
        return;
    }

    if (!tab) {
        tab = document.createElement("a");

        tab.id = "members-tab";
        tab.className = "workspace-tab";
        tab.textContent = "Участники";

        tabs.append(tab);
    }

    const active = window.location.pathname
        .endsWith("/members.html");

    tab.classList.toggle("active", active);

    if (active) {
        tab.setAttribute("aria-current", "page");
    } else {
        tab.removeAttribute("aria-current");
    }

    updateCourseLinks(course.id);
}

function updateCourseNavigation(course) {
    const owned = course.owner_id === getCurrentUserId();

    const useMyCourses =
        owned ||
        course.access_mode === "private" ||
        getCourseOrigin() === "my-courses";

    const section = useMyCourses
        ? "my-courses"
        : "courses";

    const backHref = `../${section}.html`;

    const back = document.getElementById("course-back");
    const label = document.getElementById("course-back-label");

    if (back) {
        back.href = backHref + (useMyCourses && !owned ? "?tab=joined" : "");
    }

    if (label) {
        label.textContent = useMyCourses
            ? "Мои курсы"
            : "Все курсы";
    }

    document.querySelectorAll(".sidebar-nav .sidebar-link")
        .forEach(link => {
            const active =
                link.getAttribute("href") === backHref;

            link.classList.toggle("active", active);

            if (active) {
                link.setAttribute("aria-current", "location");
            } else {
                link.removeAttribute("aria-current");
            }
        });

    updateCourseLinks(course.id, section);
}

function renderCourseInfo(course) {
    const title = document.getElementById("course-title");
    const access = document.getElementById("course-access");
    const faculty = document.getElementById("course-faculty");

    const separator = document.getElementById(
        "course-meta-separator"
    );

    if (title) {
        title.textContent = course.name;
    }

    if (access) {
        access.textContent = getAccessLabel(course.access_mode);
    }

    const facultyName = typeof course.faculty === "string"
        ? course.faculty.trim()
        : "";

    if (faculty) {
        faculty.textContent = facultyName;
        faculty.hidden = !facultyName;
    }

    if (separator) {
        separator.hidden = !facultyName;
    }

    updateMembersTab(course);
    updateCourseNavigation(course);

    document.title = `${course.name} — NSU RAG`;
}

function courseUnavailable(message) {
    for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
    for (const element of document.querySelectorAll(
        ".chat-workspace, .materials-layout, .course-workspace-toolbar, .course-workspace-meta, " +
        "#members-access-status, #members-content"
    )) element.hidden = true;
    document.getElementById("course-title").textContent = "Курс недоступен";
    document.getElementById("course-error").textContent = message;
    if (getCourseOrigin() === "my-courses") {
        document.getElementById("course-back").href = "../my-courses.html";
        document.getElementById("course-back-label").textContent = "Мои курсы";
    }
}

async function loadCourse() {
    const id = getSpaceId();
    if (!/^[1-9]\d*$/.test(id)) return courseUnavailable("Откройте курс из списка.");
    updateCourseLinks(id);
    try {
        const [course, user] = await Promise.all([
            NsuApi.request("/spaces/" + id),
            NsuApi.request("/auth/me")
        ]);
        if (String(course.id) !== id || !Number.isInteger(user.id) || typeof course.name !== "string") {
            throw new Error("Сервер вернул некорректные данные курса.");
        }
        courseUser = user;
        renderCourseInfo(course);
        document.dispatchEvent(new CustomEvent("course:loaded", { detail: course }));
    } catch (error) {
        courseUnavailable(error.message);
    }
}

document.addEventListener("course:unavailable", event => courseUnavailable(event.detail.message));
document.addEventListener("DOMContentLoaded", loadCourse);
window.addEventListener("pageshow", event => {
    if (event.persisted) location.reload();
});
