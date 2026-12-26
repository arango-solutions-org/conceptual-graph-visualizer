"""A contextual data fabric, through its HTTP service."""

from cgv_backend.adapters.fabric.backend import CdfFederationAdapter, FabricSource
from cgv_backend.adapters.fabric.service import FabricService

__all__ = ["CdfFederationAdapter", "FabricService", "FabricSource"]
