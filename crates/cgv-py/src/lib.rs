//! Python wrapper: one function, GIL released while the core runs.

use pyo3::prelude::*;

#[pyfunction]
fn call(py: Python<'_>, op: &str, input: &str) -> String {
    py.detach(|| cgv_core::call(op, input))
}

#[pymodule]
fn cgv_core_rs(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_function(wrap_pyfunction!(call, m)?)?;
    m.add("__version__", cgv_core::VERSION)?;
    Ok(())
}
