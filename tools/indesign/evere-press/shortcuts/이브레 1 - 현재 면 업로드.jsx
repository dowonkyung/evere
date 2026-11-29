#target indesign
(function () {
    var action = app.scriptMenuActions.itemByName("현재 면 업로드(&1)");
    if (!action.isValid) action = app.scriptMenuActions.itemByName("현재 면 업로드(1)");
    if (action.isValid) action.invoke();
    else alert("이브레 디지털조판시스템 패널을 한 번 열어 주세요.");
})();
