"""math_compute 的子进程端：在受限环境里执行一小段 SymPy 代码。

由 app/compute.py 以 `python -I -B sandbox_runner.py` 启动，代码从标准输入读入，结果以 JSON 写到标准输出。
本文件只依赖标准库和 sympy，不要从 app 包里导入任何东西。

限制手段（多层，但**不是**严格意义上的安全沙箱）：
1. 语法白名单：不允许 while、class、try、with、global、del 等语句；import 只认 sympy（及少数几个数学子模块）和 math，
   而且并不真的执行导入——只是把已经准备好的名字绑定过去（模型习惯性地写一句 from sympy import * 不该因此白跑一步）；
2. 名字与属性不能以下划线开头，危险的内置函数和 SymPy 里会执行外部命令 / 动态代码的函数一律禁用；
3. 所有属性访问改写为受检查的 getattr，拿不到模块对象；
4. 字符串字面量只能是符号名一类的简单内容（print 的直接参数除外）；
5. SymPy 的"字符串转表达式"入口换成不带内置函数的安全版本；
6. 由父进程加上超时、CPU / 内存 / 文件大小限制，并清空环境变量。
"""
from __future__ import annotations

import ast
import builtins
import contextlib
import io
import json
import re
import sys
import types

MAX_OUT = 6000

BLOCKED_NAMES = {
    # 内置
    "eval", "exec", "compile", "open", "input", "globals", "locals", "vars", "getattr", "setattr", "delattr", "dir", "type",
    "object", "breakpoint", "help", "memoryview", "classmethod", "staticmethod", "super", "property", "str", "repr", "ascii",
    "format", "chr", "bytes", "bytearray", "exit", "quit", "copyright", "credits", "license", "id", "hash", "callable",
    "issubclass", "iter", "next",
    # SymPy 里会执行外部命令、动态代码或读写文件的入口
    "preview", "lambdify", "sympify", "parse_expr", "test", "doctest", "init_session", "init_printing", "interactive_traversal",
    "source", "pager_print", "plot", "plot3d", "plot_implicit", "plot_parametric", "plot3d_parametric_line",
    "plot3d_parametric_surface", "textplot", "codegen", "autowrap", "ufuncify", "binary_function", "evaluate", "srepr",
    "sstr", "sstrrepr", "python", "print_python", "pycode", "ccode", "fcode", "jscode", "julia_code", "octave_code", "rust_code",
    "mathematica_code", "maple_code", "glsl_code", "rcode", "smtlib_code", "cxxcode", "dotprint", "print_gtk", "print_tree",
    "viewer", "system", "popen", "run", "load", "loads", "dump", "dumps", "save", "savefig", "write", "read", "readline",
    "func_globals", "gi_frame", "f_globals", "f_locals", "f_builtins", "cr_frame", "tb_frame", "mro", "subclasses",
}

ALLOWED_NODES = (
    ast.Module, ast.Expr, ast.Assign, ast.AugAssign, ast.AnnAssign, ast.Name, ast.Load, ast.Store, ast.Constant,
    ast.BinOp, ast.UnaryOp, ast.BoolOp, ast.Compare, ast.Call, ast.keyword, ast.Attribute, ast.Subscript, ast.Slice,
    ast.List, ast.Tuple, ast.Dict, ast.Set, ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp, ast.comprehension,
    ast.IfExp, ast.Lambda, ast.arguments, ast.arg, ast.For, ast.If, ast.Break, ast.Continue, ast.Pass, ast.Starred,
    ast.FunctionDef, ast.Return, ast.JoinedStr, ast.FormattedValue, ast.NamedExpr,
    ast.Add, ast.Sub, ast.Mult, ast.Div, ast.FloorDiv, ast.Mod, ast.Pow, ast.MatMult, ast.USub, ast.UAdd, ast.Not, ast.Invert,
    ast.And, ast.Or, ast.Eq, ast.NotEq, ast.Lt, ast.LtE, ast.Gt, ast.GtE, ast.In, ast.NotIn, ast.Is, ast.IsNot,
    ast.BitAnd, ast.BitOr, ast.BitXor, ast.LShift, ast.RShift,
)

# 允许 `from <模块> import 名字` 的 SymPy 子模块：都是纯数学内容。打印、代码生成、绘图、解析、外部调用等子模块不在其中。
SYMPY_SUBMODULES = ("sympy.abc", "sympy.stats", "sympy.ntheory", "sympy.combinatorics", "sympy.geometry")
NO_SUCH_LIB = {"numpy": "矩阵用 Matrix，数值计算用 N(expr, 位数) 或 nsolve", "scipy": "数值积分 / 求根用 Integral(...).evalf()、nsolve",
               "pandas": "这里只做数学计算", "matplotlib": "这里不能画图；要图请做交互页面", "fractions": "有理数直接写 Rational(1, 3)",
               "decimal": "高精度用 N(expr, 位数)", "itertools": "排列组合用 binomial、factorial，枚举用列表推导",
               "random": "这里不做随机模拟；随机变量用 from sympy.stats import ..."}

SAFE_STR = re.compile(r"^[A-Za-z0-9_ ,:Ͱ-Ͽ]*$")
EXTRA_STR = {"+", "-", "+-", "*", ""}


class Rejected(Exception):
    pass


def _check_name(name: str, what: str) -> None:
    if name.startswith("_") or "__" in name:
        raise Rejected(f"{what} `{name}` 不允许以下划线开头或包含双下划线。")
    if name in BLOCKED_NAMES:
        raise Rejected(f"这里不允许使用 `{name}`。")


class Guard(ast.NodeTransformer):
    """检查语法白名单，并把属性读取改写成受检查的调用。"""

    def __init__(self) -> None:
        self.free_strings: set[int] = set()
        self.imports: list[tuple[str, str, str | None]] = []  # (模块, 名字；空串表示整个模块, 别名)

    def visit_Import(self, node: ast.Import) -> ast.AST:
        for a in node.names:
            if a.asname:
                _check_name(a.asname, "别名")
            self.imports.append((a.name, "", a.asname))
        return ast.copy_location(ast.Pass(), node)

    def visit_ImportFrom(self, node: ast.ImportFrom) -> ast.AST:
        if node.level:
            raise Rejected("不支持相对导入。")
        for a in node.names:
            if a.name != "*":
                _check_name(a.name, "名字")
            if a.asname:
                _check_name(a.asname, "别名")
            self.imports.append((node.module or "", a.name, a.asname))
        return ast.copy_location(ast.Pass(), node)

    def generic_visit(self, node: ast.AST) -> ast.AST:
        if not isinstance(node, ALLOWED_NODES):
            raise Rejected(f"不支持的语法：{type(node).__name__}（只支持表达式、赋值、for、if、简单函数定义）。")
        return super().generic_visit(node)

    def visit_Call(self, node: ast.Call) -> ast.AST:
        if isinstance(node.func, ast.Name) and node.func.id == "print":
            for a in node.args:
                if isinstance(a, ast.Constant) and isinstance(a.value, str):
                    self.free_strings.add(id(a))
                elif isinstance(a, ast.JoinedStr):
                    self._free_fstring(a)
        return self.generic_visit(node)

    def _free_fstring(self, js: ast.JoinedStr) -> None:
        """f-string 里的固定文字和格式说明（如 .3f）可以是任意字符串；花括号里的表达式仍按普通规则检查。"""
        for part in js.values:
            if isinstance(part, ast.Constant):
                self.free_strings.add(id(part))
            elif isinstance(part, ast.FormattedValue) and isinstance(part.format_spec, ast.JoinedStr):
                for sub in part.format_spec.values:
                    if isinstance(sub, ast.Constant):
                        self.free_strings.add(id(sub))

    def visit_Constant(self, node: ast.Constant) -> ast.AST:
        v = node.value
        if isinstance(v, str):
            if id(node) not in self.free_strings and not (v in EXTRA_STR or (SAFE_STR.match(v) and "__" not in v and len(v) <= 200)):
                raise Rejected("字符串只能用来写符号名（字母、数字、空格、逗号、冒号）；要输出说明文字请直接写在 print(...) 的参数里。")
        elif isinstance(v, bytes):
            raise Rejected("不支持 bytes。")
        elif isinstance(v, int) and not isinstance(v, bool) and abs(v) > 10 ** 400:
            raise Rejected("整数字面量过大。")
        return node

    def visit_Name(self, node: ast.Name) -> ast.AST:
        _check_name(node.id, "名字")
        return node

    def visit_arg(self, node: ast.arg) -> ast.AST:
        _check_name(node.arg, "参数名")
        return node

    def visit_keyword(self, node: ast.keyword) -> ast.AST:
        if node.arg is not None:
            _check_name(node.arg, "关键字参数")
        return self.generic_visit(node)

    def visit_FunctionDef(self, node: ast.FunctionDef) -> ast.AST:
        _check_name(node.name, "函数名")
        if node.decorator_list:
            raise Rejected("不支持装饰器。")
        return self.generic_visit(node)

    def visit_Attribute(self, node: ast.Attribute) -> ast.AST:
        _check_name(node.attr, "属性")
        if not isinstance(node.ctx, ast.Load):
            raise Rejected("不支持给属性赋值。")
        value = self.visit(node.value)
        call = ast.Call(func=ast.Name(id="_ga_", ctx=ast.Load()), args=[value, ast.Constant(node.attr)], keywords=[])
        return ast.copy_location(call, node)


def _guarded_getattr(obj, name):
    if not isinstance(name, str) or name.startswith("_") or name in BLOCKED_NAMES:
        raise PermissionError(f"不允许访问属性 {name!r}")
    val = getattr(obj, name)
    if isinstance(val, types.ModuleType):
        raise PermissionError("不允许访问模块对象")
    return val


def _public(d: dict) -> dict:
    return {k: v for k, v in d.items() if not k.startswith("_") and k not in BLOCKED_NAMES and not isinstance(v, types.ModuleType)}


def _apply_imports(imports: list, ns: dict) -> None:
    """代码里写的 import 并不执行：只把白名单里的名字绑定到命名空间。"""
    import importlib
    import math

    base = _public({k: v for k, v in ns.items() if k not in ("mp",)})
    math_names = _public(vars(math))
    for module, name, alias in imports:
        top = module.split(".")[0]
        if module == "sympy" or module in SYMPY_SUBMODULES:
            source = base if module == "sympy" else _public(vars(importlib.import_module(module)))
            if name == "":  # import sympy / import sympy as sp / import sympy.stats as st
                if module != "sympy" and not alias:
                    raise Rejected(f"请写成 from {module} import 具体名字（或 import {module} as 别名）。")
                ns[alias or "sympy"] = types.SimpleNamespace(**source)
            elif name == "*":
                if module != "sympy":
                    ns.update(source)
            elif name in source:
                ns[alias or name] = source[name]
            elif module == "sympy.abc" and re.fullmatch(r"[A-Za-z]\w{0,20}", name):
                ns[alias or name] = ns["Symbol"](name)
            else:
                raise Rejected(f"{module} 里没有可用的 `{name}`。")
        elif module == "math":
            if name == "":
                ns[alias or "math"] = types.SimpleNamespace(**math_names)
            elif name == "*":
                continue  # 保留 SymPy 的精确版本（sqrt、pi、sin… 对数字同样适用）
            elif name in base and not alias:
                continue  # 同名时保留 SymPy 的精确版本
            elif name in math_names:
                ns[alias or name] = math_names[name]
            else:
                raise Rejected(f"math 里没有 `{name}`。")
        elif top == "sympy":
            raise Rejected(f"不能导入 {module}。SymPy 的常用名字已经全部导入，直接用即可；概率统计可以 from sympy.stats import ...。")
        elif top in NO_SUCH_LIB:
            raise Rejected(f"这里没有 {top}：{NO_SUCH_LIB[top]}。")
        else:
            raise Rejected(f"不能导入 {module}。可用的只有 sympy（常用名字已全部导入，不需要 import）和 math。")


def _install_safe_parser(sympy) -> None:
    """SymPy 的函数收到字符串参数时会用 eval 解析。换成不含内置函数、且拒绝属性访问的版本。"""
    import sympy.parsing.sympy_parser as sp

    original = sp.parse_expr
    base: dict = {}
    exec("from sympy import *", base)  # noqa: S102 - 固定字符串
    for bad in BLOCKED_NAMES:
        base.pop(bad, None)
    base["__builtins__"] = {}
    danger = {n for n in vars(builtins)} | BLOCKED_NAMES

    def safe_parse(s, local_dict=None, transformations=sp.standard_transformations, global_dict=None, evaluate=True):
        if not isinstance(s, str) or len(s) > 500:
            raise ValueError("不支持把这段内容解析为表达式。")
        if "__" in s or re.search(r"\.\s*[A-Za-z_]", s) or re.search(r"[;\\`'\"@$]|lambda", s):
            raise ValueError("字符串表达式里不允许属性访问、引号或双下划线。请直接用 Python 表达式书写。")
        for name in re.findall(r"[A-Za-z_]\w*", s):
            if name in danger:
                raise ValueError(f"字符串表达式里不允许使用 {name}。")
        return original(s, local_dict=local_dict, transformations=transformations, global_dict=dict(base), evaluate=evaluate)

    sp.parse_expr = safe_parse
    try:
        import sympy.parsing as parsing
        parsing.parse_expr = safe_parse
    except Exception:
        pass


def _fmt(val, sympy) -> str:
    try:
        text = sympy.sstr(val) if isinstance(val, (sympy.Basic, sympy.MatrixBase)) else builtins.repr(val)
    except Exception:
        text = builtins.repr(val)
    out = text
    try:
        if isinstance(val, (sympy.Basic, sympy.MatrixBase)) or (isinstance(val, (list, tuple, dict, set)) and len(text) < 1500):
            tex = sympy.latex(val)
            if tex and tex != text and len(tex) < 3000:
                out += "\nLaTeX: " + tex
    except Exception:
        pass
    return out


def main() -> None:
    code = sys.stdin.read()
    result = {"ok": False, "stdout": "", "value": None, "error": None}
    try:
        if len(code) > 20000:
            raise Rejected("代码太长。")
        tree = ast.parse(code, mode="exec")
        guard = Guard()
        tree = guard.visit(tree)
        last_expr = None
        if tree.body and isinstance(tree.body[-1], ast.Expr):
            last_expr = ast.Expression(tree.body.pop().value)
        ast.fix_missing_locations(tree)
        if last_expr is not None:
            ast.fix_missing_locations(last_expr)

        import sympy

        _install_safe_parser(sympy)
        ns: dict = {}
        exec("from sympy import *", ns)  # noqa: S102 - 固定字符串
        for bad in BLOCKED_NAMES:
            ns.pop(bad, None)
        safe_builtins = {k: getattr(builtins, k) for k in (
            "abs", "all", "any", "bool", "dict", "divmod", "enumerate", "filter", "float", "frozenset", "int", "isinstance",
            "len", "list", "map", "max", "min", "pow", "print", "range", "reversed", "round", "set", "slice", "sorted", "sum",
            "tuple", "zip", "True", "False", "None", "complex")}
        ns["__builtins__"] = safe_builtins
        ns["_ga_"] = _guarded_getattr
        ns.update({s: sympy.Symbol(s) for s in ("x", "y", "z", "t", "a", "b", "c", "u", "v", "w")})
        ns.update({s: sympy.Symbol(s, integer=True) for s in ("n", "m", "k")})
        import mpmath

        ns["mp"] = mpmath.mp
        _apply_imports(guard.imports, ns)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            exec(compile(tree, "<math_compute>", "exec"), ns)  # noqa: S102 - 已通过白名单检查
            if last_expr is not None:
                val = eval(compile(last_expr, "<math_compute>", "eval"), ns)  # noqa: S307
                if val is not None:
                    result["value"] = _fmt(val, sympy)[:MAX_OUT]
        result["stdout"] = buf.getvalue()[:MAX_OUT]
        result["ok"] = True
    except Rejected as e:
        result["error"] = f"代码被拒绝：{e}"
    except SyntaxError as e:
        result["error"] = f"语法错误：{e.msg}（第 {e.lineno} 行）"
    except MemoryError:
        result["error"] = "内存不足：表达式规模太大。"
    except RecursionError:
        result["error"] = "递归过深：表达式规模太大。"
    except BaseException as e:  # noqa: BLE001 - 子进程里统一转成错误信息
        result["error"] = f"{type(e).__name__}: {builtins.str(e)[:800]}"
    sys.stdout.write("\n@@RESULT@@" + json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
